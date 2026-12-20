'use strict';
/*
 * MCP stdio server (JSON-RPC 2.0, newline-delimited). Tools take packs
 * and documents inline and return results inline: nothing is read from
 * or written to disk, and no tool can modify a pack in place.
 */
const readline = require('node:readline');
const core = require('./core');

const TOOLS = [
  {
    name: 'kp3_pack_text',
    description: 'Pack inline documents [{path, text}] into a verifiable KP-3 knowledge pack. Returns the pack and its pin.',
    inputSchema: {
      type: 'object',
      properties: {
        documents: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, text: { type: 'string' } }, required: ['path', 'text'] } },
        name: { type: 'string' },
        description: { type: 'string' },
        redactSecrets: { type: 'boolean' },
      },
      required: ['documents'],
    },
  },
  {
    name: 'kp3_verify',
    description: 'Verify a KP-3 pack, optionally against a pin (sha256:...). Reports the exact chunk or document that does not match.',
    inputSchema: {
      type: 'object',
      properties: { pack: { type: 'object' }, pin: { type: 'string' } },
      required: ['pack'],
    },
  },
  {
    name: 'kp3_query',
    description: 'Query a verified KP-3 pack. Returns ranked chunks and a receipt that anyone can re-check against the pinned pack.',
    inputSchema: {
      type: 'object',
      properties: { pack: { type: 'object' }, query: { type: 'string' }, limit: { type: 'number' } },
      required: ['pack', 'query'],
    },
  },
  {
    name: 'kp3_inspect',
    description: 'Summarise a KP-3 pack: pin, verification status, document and chunk counts, file list.',
    inputSchema: { type: 'object', properties: { pack: { type: 'object' } }, required: ['pack'] },
  },
  {
    name: 'kp3_diff',
    description: 'Diff two KP-3 packs by document: added, removed, changed, unchanged.',
    inputSchema: {
      type: 'object',
      properties: { from: { type: 'object' }, to: { type: 'object' } },
      required: ['from', 'to'],
    },
  },
];

function callTool(name, args = {}) {
  switch (name) {
    case 'kp3_pack_text': {
      const { pack, warnings } = core.packDocuments(args.documents || [], {
        name: args.name, description: args.description, redactSecrets: Boolean(args.redactSecrets),
      });
      return { pack, warnings };
    }
    case 'kp3_verify': return core.verifyPack(args.pack, args.pin);
    case 'kp3_query': return core.queryPack(args.pack, String(args.query || ''), { limit: args.limit });
    case 'kp3_inspect': return core.inspectPack(args.pack);
    case 'kp3_diff': return core.diffPacks(args.from, args.to);
    default: throw new Error('unknown tool: ' + name);
  }
}

function handle(message) {
  const { id, method, params } = message;
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0', id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'kp3', version: '1.0.0' },
      },
    };
  }
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  if (method === 'tools/call') {
    try {
      const value = callTool(params.name, params.arguments);
      return {
        jsonrpc: '2.0', id,
        result: { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0', id,
        result: { isError: true, content: [{ type: 'text', text: err.message }] },
      };
    }
  }
  if (id === undefined) return null; // notification
  return { jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + method } };
}

function start() {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const reply = handle(message);
    if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
  });
}

if (require.main === module) start();

module.exports = { TOOLS, callTool, handle, start };
