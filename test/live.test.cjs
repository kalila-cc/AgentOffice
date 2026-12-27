'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentoffice-live-'));
  const file = (name) => path.join(root, name);
  const source = (name) => fs.readFileSync(file(name), 'utf8');
  const change = (name, text) => fs.writeFileSync(file(name), text);
  for (const dir of ['bridge', 'core']) fs.cpSync(path.join(__dirname, '..', dir), file(dir), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', 'package.json'), file('package.json'));
  const live = require(file('bridge/live.cjs'));
  const db = file('isolated.sqlite');
  t.after(() => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.match(path.basename(root), /^agentoffice-live-\w+$/);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return { file, source, change, live, db };
}
const init = { id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } };
const ready = { method: 'notifications/initialized' };
const request = (msg) => JSON.stringify({ jsonrpc: '2.0', ...msg });
const call = (name, args = {}, id = 2) => ({ id, method: 'tools/call', params: { name, arguments: args } });

test('同一 stdio 连接加载新版，清单变化只通知一次，缺文件或不兼容时保留旧版', { timeout: 12000 }, async (t) => {
  const { db, live, file, change, source } = fixture(t);
  const proc = spawn(process.execPath, ['--no-warnings', file('bridge/mcp.cjs')], {
    windowsHide: true,
    env: { ...process.env, AGENTOFFICE_DB: db },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const ended = once(proc, 'exit');
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  let log = '';
  proc.stderr.on('data', (x) => (log += x));
  const read = async () => {
    const row = await lines.next();
    assert.ok(!row.done, log);
    return JSON.parse(row.value);
  };
  const write = (msg) => proc.stdin.write(request(msg) + '\n');
  const rpc = async (msg) => {
    write(msg);
    const reply = await read();
    assert.equal(reply.id, msg.id, JSON.stringify(reply).slice(0, 200));
    assert.ok(!reply.error && !reply.result.isError);
    return reply.result;
  };
  const runtime = async () => (await rpc(call('guide'))).structuredContent.runtime;
  try {
    assert.equal((await rpc(init)).capabilities.tools.listChanged, true);
    write(ready);
    const original = live.published();
    assert.equal((await runtime()).revision, original);
    assert.ok(!fs.existsSync(db));
    const project = (await rpc(call('createProject', { name: '保留记录' }))).structuredContent;
    const tools = source('bridge/tools.cjs');
    const service = tools.replace(
      "if (name === 'guide') return guide(args.topic);",
      "if (name === 'guide') return { ...guide(args.topic), upgraded: true };",
    );
    assert.notEqual(tools, service);
    change('bridge/tools.cjs', service);
    assert.equal((await rpc(call('guide'))).structuredContent.upgraded, undefined);
    const changed = live.publish();
    assert.equal((await runtime()).revision, changed);
    assert.equal((await rpc(call('guide'))).structuredContent.upgraded, true);
    change('bridge/tools.cjs', service + "\nadd('sample', '只读示例', {}, [], true);");
    const added = live.publish();
    assert.deepEqual(await read(), { jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
    const catalog = await rpc({ id: 3, method: 'tools/list' });
    assert.ok(catalog.tools.some((t) => t.name === 'sample'));
    assert.equal((await runtime()).revision, added);
    change('bridge/tools.cjs', tools);
    live.publish();
    assert.match((await runtime()).warning, /不兼容/);
    assert.equal((await runtime()).revision, added);
    change('bridge/release.sha256', 'invalid');
    assert.match((await runtime()).warning, /发布标记/);
    change('bridge/release.sha256', '0'.repeat(64));
    assert.match((await runtime()).warning, /不完整/);
    change('bridge/tools.cjs', 'broken!!');
    assert.throws(() => live.publish());
    assert.equal(live.published(), '0'.repeat(64));
    change('bridge/release.sha256', live.revision());
    assert.equal((await runtime()).revision, added);
    change('bridge/tools.cjs', service + "\nadd('sample', '只读示例', {}, [], true);\n// restored\n");
    const recovered = live.publish();
    assert.equal((await runtime()).revision, recovered);
    assert.equal((await runtime()).warning, undefined);
    const rows = JSON.parse((await rpc(call('list'))).content[0].text);
    assert.deepEqual(
      rows.map((p) => p.id),
      [project.id],
    );
  } finally {
    proc.stdin.end();
    assert.equal((await ended)[0], 0, log);
  }
});

test('等待任务启动时发布新版，先完成旧请求再切换，不重复写入', async (t) => {
  const { db, file, change, live } = fixture(t);
  const prev = process.env.AGENTOFFICE_DB;
  process.env.AGENTOFFICE_DB = db;
  change('core/capacity.cjs', 'let n=0;exports.capacity=()=>n++ ? {maxHeavy:1} : {maxHeavy:0,cooldownMs:40};');
  const initial = live.publish();
  const server = require(file('bridge/mcp.cjs')).server();
  const send = (msg) => server.receive(request(msg));
  const run = (...args) => send(call(...args)).result.structuredContent;
  try {
    send(init);
    send(ready);
    const p = run('createProject', { name: '批次验证' });
    const dep = run('createDepartment', { projectId: p.id, name: '渲染部' });
    const worker = run('createMember', { departmentId: dep.id, name: '测试', role: '渲染师' });
    const job = run('createPack', {
      projectId: p.id, actorId: dep.leadId, assigneeId: worker.id, title: '渲染', workload: 'heavy',
      writeScope: '渲染输出目录', readOnlyScope: '原画',
    });
    const pending = send(call('startPack', { packId: job.id, actorId: worker.id }, 30));
    assert.ok(pending instanceof Promise);
    change('core/capacity.cjs', 'exports.capacity=()=>({maxHeavy:0,reason:"新版限制"});');
    const latest = live.publish();
    assert.equal(run('guide').runtime.revision, initial);
    const started = await pending;
    assert.equal(started.id, 30);
    assert.equal(started.result.structuredContent.status, 'working');
    assert.equal(run('guide').runtime.revision, latest);
    assert.equal(run('status', { projectId: p.id }).capacity.heavy.reason, '新版限制');
    const events = run('snapshot', { projectId: p.id, packId: job.id, view: 'events' });
    assert.equal(events.items.filter((e) => e.text.includes('开始执行')).length, 1);
  } finally {
    server.close();
    if (prev === undefined) delete process.env.AGENTOFFICE_DB;
    else process.env.AGENTOFFICE_DB = prev;
  }
});
