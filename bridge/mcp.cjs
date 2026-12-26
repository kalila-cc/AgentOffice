#!/usr/bin/env node
'use strict';

// Only newline-delimited JSON-RPC goes to stdout. The database is opened on
// the first project operation. Discovery and guide requests need no database.
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const { tools, lazyStore, invoke, instructions } = require('./tools.cjs');
const protocols = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const record = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const error = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

function server() {
  const db = lazyStore();
  let version;
  function receive(line) {
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      return error(null, -32700, 'Parse error');
    }
    if (!record(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
      return error(null, -32600, 'Invalid Request');
    }
    const { id, method, params = {} } = request;
    // In particular, notifications must never trigger a write.
    if (!Object.hasOwn(request, 'id')) return;
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) return error(null, -32600, 'Invalid request id');
    if (!record(params)) return error(id, -32602, 'Expected object parameters');
    const success = (result) => ({ jsonrpc: '2.0', id, result });
    if (method === 'ping') return success({});
    if (method === 'initialize') {
      if (version) return error(id, -32600, 'Already initialized');
      if (typeof params.protocolVersion !== 'string') return error(id, -32602, 'Missing protocolVersion');
      version = protocols.includes(params.protocolVersion) ? params.protocolVersion : protocols[0];
      return success({
        protocolVersion: version,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'agentoffice', version: '0.1.0' },
        instructions,
      });
    }
    if (!version) return error(id, -32002, 'Initialize first');
    if (method === 'tools/list') return success({ tools });
    // Codex probes both resource lists even for tools-only connections.
    if (method === 'resources/list') return success({ resources: [] });
    if (method === 'resources/templates/list') return success({ resourceTemplates: [] });
    if (method !== 'tools/call') return error(id, -32601, 'Method not found');
    if (!tools.some((t) => t.name === params.name)) return error(id, -32602, 'Unknown tool');
    try {
      const data = invoke(db, params.name, params.arguments === undefined ? {} : params.arguments);
      const result = { content: [{ type: 'text', text: JSON.stringify(data) }], isError: false };
      if (record(data) && version >= '2025-06-18') result.structuredContent = data;
      return success(result);
    } catch (cause) {
      return success({ content: [{ type: 'text', text: cause.message || '操作失败' }], isError: true });
    }
  }
  return { receive, close: () => db.close() };
}

async function stdio() {
  const rpc = server();
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  try {
    for await (const line of input) {
      if (!line.trim()) continue;
      const reply = rpc.receive(line);
      if (reply && !process.stdout.write(JSON.stringify(reply) + '\n')) await once(process.stdout, 'drain');
    }
  } finally {
    rpc.close();
  }
}

if (require.main === module) {
  stdio().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
module.exports = { server, stdio };
