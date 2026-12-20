'use strict';
/* Local studio server. Binds to 127.0.0.1 only; packs are sent by the
 * browser page and never stored on disk here. */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const core = require('./core');

const INDEX = path.join(__dirname, '..', 'public', 'index.html');
const MAX_BODY = 8 * 1024 * 1024;

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const parts = [];
    req.on('data', (part) => {
      size += part.length;
      if (size > MAX_BODY) { reject(new Error('request body too large')); req.destroy(); return; }
      parts.push(part);
    });
    req.on('end', () => {
      try { resolve(parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {}); }
      catch { reject(new Error('invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    try {
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(fs.readFileSync(INDEX, 'utf8'));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/demo') {
        sendJson(res, 200, { pack: core.demoPack() });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/pack') {
        const body = await readBody(req);
        const { pack, warnings } = core.packDocuments(body.documents || [], {
          name: body.name, description: body.description, redactSecrets: Boolean(body.redactSecrets),
        });
        sendJson(res, 200, { pack, warnings });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/verify') {
        const body = await readBody(req);
        sendJson(res, 200, core.verifyPack(body.pack, body.pin));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/query') {
        const body = await readBody(req);
        sendJson(res, 200, core.queryPack(body.pack, String(body.query || ''), { limit: body.limit }));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/inspect') {
        const body = await readBody(req);
        sendJson(res, 200, core.inspectPack(body.pack));
        return;
      }
      sendJson(res, 404, { error: 'not found' });
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
  });
}

function start(port = 4173) {
  const server = createServer();
  server.listen(port, '127.0.0.1', () => {
    console.log('KP-3 studio: http://127.0.0.1:' + port + '  (local only)');
  });
  return server;
}

if (require.main === module) start(Number(process.argv[2]) || 4173);

module.exports = { createServer, start };
