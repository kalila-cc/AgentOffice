#!/usr/bin/env node
'use strict';

// Only newline-delimited JSON-RPC goes to stdout. The database is opened on
// the first project operation. Discovery and guide requests need no database.
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const live = require('./live.cjs');
const { version: appVersion } = require('../package.json');
const protocols = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const record = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const error = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

function server(fixedDb, notify) {
  const pending = new Map();
  let version;
  let initialized = false,
    closed = false,
    problem = '';
  let failedId,
    retryAt = 0;
  let current = fixedDb ? { ...require('./tools.cjs'), db: fixedDb } : live.load(live.published());
  function refresh() {
    // Only deferred starts can outlive a receive() call. Finish or cancel those
    // with their original database, request ID, and validated arguments first.
    if (closed || fixedDb || pending.size) return;
    let next, id;
    try {
      id = live.published();
      if (id === current.id) {
        problem = '';
        failedId = undefined;
        return;
      }
      if (id === failedId && Date.now() < retryAt) return;
      next = live.load(id, current);
      if (live.published() !== id) throw Error('MCP 发布正在切换');
    } catch (error) {
      next?.db.close();
      failedId = id;
      retryAt = Date.now() + 2000;
      const warning = 'MCP 更新未生效，继续使用当前版本。' + error.message;
      if (problem !== warning) console.error(warning);
      problem = warning;
      return;
    }
    const previous = current;
    current = next;
    problem = '';
    failedId = undefined;
    previous.db.close();
    if (initialized && JSON.stringify(previous.tools) !== JSON.stringify(next.tools)) {
      notify?.({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
    }
  }
  const unwatch = notify && !fixedDb ? live.watch(refresh) : null;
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
    if (!Object.hasOwn(request, 'id')) {
      if (method === 'notifications/cancelled') pending.get(params?.requestId)?.abort();
      if (method === 'notifications/initialized' && version) initialized = true;
      return;
    }
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) return error(null, -32600, 'Invalid request id');
    if (!record(params)) return error(id, -32602, 'Expected object parameters');
    if (pending.has(id)) return error(id, -32600, 'Request already pending');
    if (method === 'tools/call' || method === 'tools/list' || method === 'initialize') refresh();
    const { tools, instructions, invoke, db } = current;
    const success = (result) => ({ jsonrpc: '2.0', id, result });
    if (method === 'ping') return success({});
    if (method === 'initialize') {
      if (version) return error(id, -32600, 'Already initialized');
      if (typeof params.protocolVersion !== 'string') return error(id, -32602, 'Missing protocolVersion');
      version = protocols.includes(params.protocolVersion) ? params.protocolVersion : protocols[0];
      return success({
        protocolVersion: version,
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'agentoffice', version: appVersion },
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
    const args = params.arguments === undefined ? {} : params.arguments;
    function done(data) {
      if (params.name === 'guide' && !args.topic && current.id) {
        data = {
          ...data,
          runtime: {
            revision: current.id,
            toolCount: current.tools.length,
            ...(problem ? { warning: problem } : {}),
          },
        };
      }
      const result = { content: [{ type: 'text', text: JSON.stringify(data) }], isError: false };
      if (record(data) && version >= '2025-06-18') result.structuredContent = data;
      return success(result);
    }
    function fail(cause) {
      const hint = ['AO_PROJECT_LIMIT', 'AO_HEAVY_LIMIT'].includes(cause.code)
        ? '。任务未启动，请结束本轮。负责人下次查看 status 的 dispatch，按原任务重新调度。'
        : '';
      return success({ content: [{ type: 'text', text: (cause.message || '操作失败') + hint }], isError: true });
    }
    // Only a validated start blocked by the short observation window can wait.
    // The transaction has rolled back. Keep stdin responsive and hold no lock.
    async function deferStart(first) {
      const controller = new AbortController();
      pending.set(id, controller);
      const guarded = { ...args, ...first.expected };
      let reason = first;
      try {
        // At most two windows (24 s total) if another process wins the first slot.
        for (let i = 0; i < 2 && reason.cooldownMs; i++) {
          await sleep(reason.cooldownMs, undefined, { signal: controller.signal });
          if (controller.signal.aborted) return;
          try {
            return done(db.call('startPack', guarded));
          } catch (cause) {
            reason = cause;
          }
        }
        return fail(reason);
      } catch (cause) {
        if (!controller.signal.aborted) return fail(cause);
      } finally {
        pending.delete(id);
        if (!pending.size) refresh();
      }
    }
    try {
      return done(invoke(db, params.name, args));
    } catch (cause) {
      if (params.name === 'startPack' && cause.cooldownMs && cause.expected) return deferStart(cause);
      return fail(cause);
    }
  }
  function close() {
    if (closed) return;
    closed = true;
    unwatch?.();
    for (const controller of pending.values()) controller.abort();
    current.db.close();
  }
  return { receive, close };
}

async function stdio() {
  const send = (reply) => !reply || process.stdout.write(JSON.stringify(reply) + '\n');
  const rpc = server(undefined, send);
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  try {
    for await (const line of input) {
      if (!line.trim()) continue;
      const reply = rpc.receive(line);
      if (reply instanceof Promise) reply.then(send);
      else if (!send(reply)) await once(process.stdout, 'drain');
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
