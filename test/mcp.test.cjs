'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const path = require('node:path');
const fs = require('node:fs');
const entry = (name) => path.resolve(__dirname, '..', 'bridge', name + '.cjs');
const init = (protocolVersion) => ({
  jsonrpc: '2.0',
  id: 'init',
  method: 'initialize',
  params: { protocolVersion, capabilities: {}, clientInfo: { name: 'local-test', version: '1' } },
});
const ready = { jsonrpc: '2.0', method: 'notifications/initialized' };

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(__dirname, 'mcp test '));
  const file = path.join(dir, 'office.sqlite');
  t.after(() => {
    for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(file + suffix, { force: true });
    fs.rmdirSync(dir);
  });
  return { file, options: { windowsHide: true, env: { ...process.env, AGENTOFFICE_DB: file } } };
}

test('stdio 协议协商、错误恢复、通知不写入、发现工具无需连接数据库', (t) => {
  const { file, options } = fixture(t);
  for (const version of ['2024-11-05', '2025-06-18', '2025-11-25', '2099-01-01']) {
    const lines = [
      '{bad-json',
      { jsonrpc: '2.0', id: 0, method: 'tools/list' },
      init(version),
      ready,
      { jsonrpc: '2.0', method: 'tools/call', params: { name: 'createProject', arguments: { name: '跳过通知' } } },
      { jsonrpc: '2.0', id: 1, method: 'ping' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'run' } },
      { jsonrpc: '2.0', id: 4, method: 'not/implemented' },
    ];
    const raw = spawnSync(process.execPath, ['--no-warnings', entry('mcp')], {
      ...options,
      encoding: 'utf8',
      input: lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\r\n') + '\r\n',
    });
    assert.equal(raw.status, 0, raw.stderr);
    const responses = raw.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      responses.map((r) => r.id),
      [null, 0, 'init', 1, 2, 3, 4],
    );
    assert.equal(responses[0].error.code, -32700);
    assert.equal(responses[1].error.code, -32002);
    assert.equal(responses[2].result.protocolVersion, version === '2099-01-01' ? '2025-11-25' : version);
    assert.deepEqual(responses[2].result.serverInfo, { name: 'agentoffice', version: require('../package.json').version });
    assert.deepEqual(responses[3].result, {});
    const tools = responses[4].result.tools;
    assert.match(responses[2].result.instructions, /guide/);
    assert.match(responses[2].result.instructions, /质量组.*架构组/);
    assert.match(responses[2].result.instructions, /新增职能优先独立建组.*后续新增成员.*不重复确认/);
    assert.match(tools.find((t) => t.name === 'updateDepartment').description, /原部门更名.*createDepartment/);
    assert.match(tools.find((t) => t.name === 'createDepartment').description, /职责一致.*独立性.*复用/);
    assert.match(tools.find((t) => t.name === 'createMember').description, /授权范围内.*不重复确认/);
    for (const name of ['createProject', 'updateProject'])
      assert.equal(tools.find((t) => t.name === name).inputSchema.properties.hasDevelopment.type, 'boolean');
    for (const name of ['createDepartment', 'updateDepartment'])
      assert.deepEqual(tools.find((t) => t.name === name).inputSchema.properties.discipline.enum,
        ['auto', 'development', 'quality', 'architecture', 'other']);
    assert.equal(tools.length, 24);
    assert.equal(new Set(tools.map((x) => x.name)).size, tools.length);
    for (const tool of ['guide', 'status', 'changes', 'context', 'heavyLog'])
      assert.equal(tools.find((t) => t.name === tool).annotations.readOnlyHint, true);
    assert.equal(
      tools.some((t) => t.name === 'setLimits'),
      false,
    );
    assert.equal(tools.find((t) => t.name === 'createPack').inputSchema.properties.workload.default, 'normal');
    const phases = tools.find((t) => t.name === 'updatePack').inputSchema.properties.phases;
    assert.ok(phases.items.enum.includes('benchmark'));
    assert.deepEqual(tools.find((t) => t.name === 'progressPack').inputSchema.properties.nextPhase, phases.items);
    assert.equal(tools.find((t) => t.name === 'startPack').inputSchema.properties.expectedUpdatedAt.type, 'string');
    assert.deepEqual(tools.find((t) => t.name === 'updatePack').inputSchema.properties.workload.enum, [
      'normal',
      'heavy',
    ]);
    assert.equal(tools.find((x) => x.name === 'snapshot').annotations.readOnlyHint, true);
    assert.equal(responses[5].error.code, -32602);
    assert.equal(responses[6].error.code, -32601);
    assert.equal(fs.existsSync(file), false);
  }
});

test('guide 只读返回目录、单章或全文，CLI 与 MCP 均不打开数据库', (t) => {
  const { file, options } = fixture(t);
  const cwd = path.dirname(file);
  const guide = (args) => ({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'guide', arguments: args },
  });
  const doc = fs.readFileSync(path.resolve(__dirname, '../README.ai.md'), 'utf8');
  const cli = spawnSync(process.execPath, [entry('cli'), 'guide'], { ...options, cwd, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  const directory = JSON.parse(cli.stdout);
  const topics = directory.topics.map((item) => item.topic);
  assert.deepEqual(
    directory.topics
      .filter((item) => item.topic !== 'all')
      .map((item) => item.title)
      .sort(),
    [...doc.matchAll(/^## (.+)$/gm)].map((m) => m[1]).sort(),
  );
  for (const topic of [
    'project',
    'engineering',
    'sessions',
    'context',
    'department',
    'worker',
    'review',
    'reporting',
    'workload',
    'all',
  ])
    assert.ok(topics.includes(topic));

  const requests = [
    init('2025-11-25'),
    ready,
    { jsonrpc: '2.0', id: 0, method: 'tools/list' },
    guide(),
    guide({ topic: '../README.md' }),
    guide({ path: file }),
    guide({ topic: null }),
    ...topics.map((topic) => guide({ topic })),
  ];
  const proc = spawnSync(process.execPath, [entry('mcp')], {
    ...options,
    cwd,
    encoding: 'utf8',
    input: requests.map((r) => JSON.stringify(r)).join('\n') + '\n',
  });
  assert.equal(proc.status, 0, proc.stderr);
  const [, discovery, index, traversal, extra, invalid, ...results] = proc.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line).result);
  const spec = discovery.tools.find((tool) => tool.name === 'guide');
  const fields = discovery.tools.find((tool) => tool.name === 'updateMember').inputSchema.properties;
  assert.deepEqual(fields.activity.enum, ['review', 'coordinate', 'report', 'progress', 'pause', 'finish']);
  assert.ok(fields.activityId && fields.note && fields.packId && fields.expectedRevision);
  const progress = discovery.tools.find((tool) => tool.name === 'progressPack').inputSchema.properties;
  for (const field of [fields.note, progress.note]) assert.match(field.description, /1–2 句.*32 字/);
  assert.match(progress.note.description, /nextPhase.*只写已完成的事.*等待放行/);
  const report = discovery.tools.find((tool) => tool.name === 'report');
  assert.match(report.inputSchema.properties.text.description, /1–2 句.*60 字.*结果.*影响/);
  assert.equal(spec.annotations.readOnlyHint, true);
  assert.equal(spec.annotations.destructiveHint, false);
  assert.deepEqual(spec.inputSchema.required, []);
  assert.deepEqual(spec.inputSchema.properties.topic.enum, topics);
  assert.deepEqual(index.structuredContent.topics, directory.topics);
  assert.equal(index.structuredContent.runtime.revision, require('../bridge/live.cjs').revision());
  assert.equal(index.structuredContent.content, undefined);
  for (const failure of [traversal, extra, invalid]) assert.equal(failure.isError, true);
  assert.equal(results.length, topics.length);
  for (const [i, result] of results.entries()) {
    const { topic, title, content } = result.structuredContent;
    assert.equal(result.isError, false);
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
    assert.deepEqual({ topic, title }, directory.topics[i]);
    if (['workflow', 'worker', 'review', 'workload'].includes(topic)) assert.match(content, /1–2 句.*32 字/);
    if (['workflow', 'worker', 'workload'].includes(topic)) assert.match(content, /只写已完成的事.*等待放行/);
    if (['workflow', 'reporting'].includes(topic)) assert.match(content, /1–2 句.*60 字/);
    if (['project', 'department', 'review'].includes(topic)) {
      assert.match(content, /一线成员/);
      assert.match(content, /不直接改工程|不可亲自修|不代修/);
      assert.doesNotMatch(content, /主管兼任|可自己执行|退回主管，/);
    }
    if (['project', 'department'].includes(topic)) assert.match(content, /新增职能优先独立建组/);
    if (topic === 'project') {
      assert.match(content, /engineering.*质量组和架构组/);
      assert.match(content, /createDepartment.*保留原部门.*独立美术走查/);
      assert.match(content, /后续新增成员.*不重复确认/);
    }
    if (['project', 'department', 'sessions'].includes(topic)) {
      for (const term of ['xhigh', 'thinking', 'medium', '质量组和架构组']) assert.ok(content.includes(term), term);
    }
    if (topic === 'sessions') {
      assert.match(content, /create_thread.*send_message_to_thread/);
      assert.match(content, /后续新增成员.*新部门和原部门.*不重复确认/);
      assert.match(content, /只指定了某批次.*不能扩大授权/);
      assert.match(content, /收窄或撤销范围时按最新要求/);
    }
    if (topic === 'status') assert.match(content, /delegation\.checkEffort/);
    if (topic === 'workflow' || topic === 'review') {
      for (const word of ['updateMember', 'activityId', 'expectedRevision', 'reviewPack', 'pause', '60 分钟'])
        assert.ok(content.includes(word), word);
    }
    if (topic === 'workload') {
      for (const term of ['phases', 'progressPack', 'expectedUpdatedAt', 'requiresStart', 'benchmark', 'pauseAfterPhase'])
        assert.ok(content.includes(term), term);
    }
    if (topic === 'engineering') {
      for (const term of ['reviewerId', 'expectedRevision', '原工程师', '复用', '磁盘', 'saveContext'])
        assert.ok(content.includes(term), term);
    }
    if (topic === 'review') {
      assert.match(content, /公共模块/);
      assert.match(content, /needsDelegation/);
      assert.match(content, /已验收.*查重/);
    }
    if (topic === 'all') assert.equal(content, doc);
    else {
      assert.ok(content.length > 0 && doc.includes(content));
      assert.doesNotMatch(content, /^## /m);
    }
  }
  assert.equal(fs.existsSync(file), false);
});

test('成品版 guide 读取安装根目录的最新指南，缺失时只影响指南查询', (t) => {
  const dir = fs.mkdtempSync(path.join(__dirname, 'guide test '));
  const bridge = path.join(dir, 'resources', 'app', 'bridge');
  const doc = path.join(dir, 'README.ai.md');
  const script = path.join(bridge, 'guide.cjs');
  fs.mkdirSync(bridge, { recursive: true });
  t.after(() => {
    for (const file of [script, doc]) fs.rmSync(file, { force: true });
    for (const folder of [bridge, path.dirname(bridge), path.join(dir, 'resources'), dir]) fs.rmdirSync(folder);
  });
  fs.copyFileSync(entry('guide'), script);
  const { guide } = require(script);
  assert.throws(() => guide('project'), /无法读取 README\.ai\.md/);
  fs.writeFileSync(doc, '# test\r\n\r\n## 项目负责人\r\n\r\n初稿\r\n\r\n## 部门主管\r\n其他内容');
  assert.equal(guide('project').content, '初稿');
  fs.writeFileSync(doc, '# test\n\n## 项目负责人\n\n更新后的内容\n\n### 小节\n说明\n');
  assert.equal(guide('project').content, '更新后的内容\n\n### 小节\n说明');
  assert.throws(() => guide('worker'), /缺少「一线成员」/);
  assert.throws(() => guide('../README.md'), /未知主题/);
});

function delayedStart(t, windows = 1) {
  const { Store } = require('../core/store.cjs');
  const { server } = require('../bridge/mcp.cjs');
  let checks = 0;
  const db = new Store(':memory:', {
    capacity: () => (++checks <= windows ? { maxHeavy: 0, cooldownMs: 10, reason: '观察期' } : { maxHeavy: 2 }),
  });
  const rpc = server(db);
  t.after(() => rpc.close());
  const send = (data) => rpc.receive(JSON.stringify({ jsonrpc: '2.0', ...data }));
  send(init('2025-11-25'));
  const project = db.call('createProject', { name: '并行验证' });
  const dep = db.call('createDepartment', { projectId: project.id, name: '制作' });
  const worker = db.call('createMember', { departmentId: dep.id, name: '小雨', role: '渲染师', sessionId: 'old' });
  const pack = db.call('createPack', {
    projectId: project.id,
    title: '渲染',
    assigneeId: worker.id,
    workload: 'heavy',
  });
  const args = { packId: pack.id, actorId: worker.id };
  const start = () => send({ id: 1, method: 'tools/call', params: { name: 'startPack', arguments: args } });
  const status = () => db.call('getPack', { packId: pack.id }).status;
  const log = (onlyRejected = false) => db.call('heavyLog', { projectId: project.id, onlyRejected });
  return { db, rpc, args, send, start, status, log, checks: () => checks };
}

test('MCP 观察期异步等待并重新竞争名额，不占写锁、不阻塞其他请求', async (t) => {
  const { db, send, start, status, checks, log } = delayedStart(t, 2);
  const pending = start();
  assert.deepEqual(log().counts, { deferred: 1 });
  assert.equal(log(true).total, 0);
  assert.equal(db.db.isTransaction, false);
  assert.equal(status(), 'todo');
  assert.deepEqual(send({ id: 2, method: 'ping' }).result, {});
  assert.equal((await pending).result.structuredContent.status, 'working');
  assert.equal(status(), 'working');
  assert.equal(checks(), 3);
  assert.deepEqual(log().counts, { started: 1 });
  assert.deepEqual(
    log().items[0].checks.map((c) => c.gate),
    ['cooldown', 'cooldown', null],
  );
  assert.equal(log(true).total, 0);
});

test('同一任务在观察期收到另一次申请，按最终检查顺序关联后续启动记录', async (t) => {
  const { db, args, start, log } = delayedStart(t);
  const pending = start();
  const retry = db.capacity;
  db.capacity = () => ({ maxHeavy: 0, gate: 'memory', reason: '内存不足' });
  assert.throws(() => db.call('startPack', args), /内存不足/);
  db.capacity = retry;
  assert.equal((await pending).result.isError, false);
  const list = log();
  assert.deepEqual(list.counts, { rejected: 1, started: 1 });
  assert.equal(list.items[0].outcome, 'started');
  assert.equal(list.items[1].nextStartedAt, list.items[0].checkedAt);
});

test('任务启动最多等两个观察期，资源不足直接返回，不留下后台作业', async (t) => {
  const { db, start, checks, status, log } = delayedStart(t, 3);
  assert.match((await start()).result.content[0].text, /任务未启动/);
  assert.equal(log(true).total, 1);
  assert.equal(log(true).items[0].checks.length, 3);
  assert.equal(checks(), 3);
  db.capacity = () => ({ maxHeavy: 0, reason: '内存不足' });
  assert.match(start().result.content[0].text, /内存不足/);
  assert.equal(status(), 'todo');
});

test('观察期间修改任务、换会话或取消请求均不能启动任务，断开连接也撤销等待', async (t) => {
  for (const change of ['edit', 'bind', 'cancel', 'close']) {
    const { db, rpc, args, start, send, status, checks, log } = delayedStart(t);
    const pending = start();
    if (change === 'edit') db.call('updatePack', { packId: args.packId, title: '新要求' });
    if (change === 'bind') db.call('updateMember', { memberId: args.actorId, sessionId: 'new' });
    if (change === 'cancel') send({ method: 'notifications/cancelled', params: { requestId: 1 } });
    if (change === 'close') rpc.close();
    const reply = await pending;
    if (change === 'edit' || change === 'bind') assert.match(reply.result.content[0].text, /已变更/);
    else assert.equal(reply, undefined);
    assert.equal(checks(), 1);
    if (change !== 'close') assert.equal(status(), 'todo');
    if (change !== 'close') assert.equal(log(true).total, 0);
    if (change === 'edit' || change === 'bind') assert.equal(log().items[0].outcome, 'interrupted');
  }
});

test('MCP 与 CLI 共用隔离库，从注册、分工、返工到验收及合并收件', { timeout: 20000 }, async (t) => {
  const { options } = fixture(t);
  const child = spawn(process.execPath, ['--no-warnings', entry('mcp')], options);
  const exit = once(child, 'close');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (s) => {
    stderr += s;
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
  function send(data) {
    child.stdin.write(JSON.stringify(data) + '\n');
  }
  async function ask(data) {
    send(data);
    const line = await lines.next();
    assert.equal(line.done, false, stderr);
    const response = JSON.parse(line.value);
    assert.equal(response.id, data.id);
    assert.equal(response.error, undefined, JSON.stringify(response.error));
    return response.result;
  }
  let id = 100;
  async function call(name, args, fail = false) {
    const result = await ask({ jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args } });
    assert.equal(result.isError, fail, name + ' ' + result.content[0].text);
    if (fail) return result.content[0].text;
    const data = JSON.parse(result.content[0].text);
    if (!Array.isArray(data)) assert.deepEqual(data, result.structuredContent);
    return data;
  }
  function cli(args, input) {
    return spawnSync(process.execPath, ['--no-warnings', entry('cli'), ...args], {
      ...options,
      encoding: 'utf8',
      input,
    });
  }
  try {
    await ask(init('2025-11-25'));
    send(ready);
    assert.deepEqual(await call('list', {}), []);
    await call('createProject', { name: '甲', maxActive: 0 }, true);
    await call('createProject', { name: '甲', unknownFlag: '1' }, true);
    await call('createProject', JSON.parse('{"name":"甲","__proto__":{}}'), true);
    await call('createProject', { name: '' }, true);
    await call('createMember', { effort: 'unrecognized' }, true);
    const p = await call('createProject', {
      name: '中文 项目',
      leadName: '甲',
      sessionId: 'thread-a',
      maxActive: 2,
    });
    const projectId = p.id;
    const dept = await call('createDepartment', { projectId, name: '美术部', leadName: '乙', actorId: p.leadId });
    for (const assigneeId of [p.leadId, dept.leadId]) {
      const invalid = { projectId, assigneeId, title: '主管改一行', actorId: p.leadId };
      assert.match(await call('createPack', invalid, true), /一线成员/);
      assert.match(cli(['createPack', JSON.stringify(invalid)]).stderr, /一线成员/);
    }
    assert.match((await call('status', { projectId, memberId: dept.leadId })).delegation.rule, /禁止改/);
    const register = { departmentId: dept.id, role: '角色设计师', effort: 'xhigh', actorId: dept.leadId };
    const scope = { projectId, memberId: dept.leadId };
    const initial = await call('status', scope);
    assert.equal(initial.scope.type, 'department');
    const worker = await call('createMember', { ...register, name: '丙', sessionId: 'thread-c' });
    const bind = { memberId: worker.id, actorId: dept.leadId, expectedSessionId: '' };
    assert.match(await call('updateMember', { ...bind, sessionId: 'other' }, true), /会话已变更/);
    assert.equal((await call('updateMember', { ...bind, sessionId: 'thread-c' })).id, worker.id);
    await call('createMember', { ...register, name: '丁', sessionId: 'thread-c' }, true);
    await call('createMember', { ...register, name: '丁', sessionId: 'thread-d' });
    const team = await call('snapshot', { projectId, view: 'team', limit: 2, offset: 1 });
    const joined = cli(['changes', JSON.stringify({ ...scope, cursor: initial.cursor })]);
    assert.equal(joined.status, 0, joined.stderr);
    assert.equal(JSON.parse(joined.stdout).events.length, 2);
    const digest = JSON.parse(cli(['status', JSON.stringify(scope)]).stdout);
    assert.equal(digest.roles.items.find((r) => r.role === '角色设计师').free, 2);
    const noEvents = await call('changes', { ...scope, cursor: digest.cursor });
    assert.deepEqual(noEvents, { events: [], cursor: digest.cursor });
    assert.equal(team.members.total, 4);
    assert.equal(team.members.items.length, 2);
    assert.deepEqual(
      team.members.items.map((m) => m.suggestedThreadTitle),
      ['乙 · 美术部主管｜中文 项目', '丙 · 角色设计师｜中文 项目'],
    );
    const pack = await call('createPack', {
      projectId,
      title: '剑士全套动作',
      assigneeId: worker.id,
      criteria: '四套动作',
      actorId: dept.leadId,
    });
    assert.equal(pack.workload, 'normal');
    await call('updatePack', { packId: pack.id, workload: 'invalid', actorId: dept.leadId }, true);
    await call('updatePack', { packId: pack.id, workload: 'heavy', actorId: dept.leadId });
    await call('updatePack', { packId: pack.id, criteria: '四套动作与转场', actorId: dept.leadId });
    const active = { packId: pack.id, actorId: worker.id };
    await call('startPack', active);
    await call('progressPack', { ...active, progress: 100 }, true);
    await call('progressPack', { ...active, progress: 65, note: '已完成初稿' });
    await call('submitPack', { ...active, output: 'v1/\n初稿' });
    await call('reviewPack', { ...active, accept: true }, true);
    const review = { packId: pack.id, actorId: dept.leadId, expectedRevision: 1 };
    assert.match(await call('reviewPack', { packId: pack.id, accept: true }, true), /actorId/);
    const redo = await call('reviewPack', { ...review, accept: false, feedback: '调整步伐' });
    assert.equal(redo.handoff.memberId, worker.id);
    assert.equal(redo.handoff.packId, pack.id);
    assert.equal(redo.handoff.sessionId, 'thread-c');
    assert.match(await call('startPack', { packId: pack.id }, true), /actorId/);
    assert.match(await call('startPack', { packId: pack.id, actorId: dept.leadId }, true), /仅执行人/);
    assert.match(
      await call('updatePack', { packId: pack.id, actorId: p.leadId, assigneeId: p.leadId }, true),
      /原执行人/,
    );
    await call('startPack', active);
    await call('submitPack', { ...active, output: 'v2/\n已修订' });
    assert.match(await call('reviewPack', { ...review, accept: true }, true), /版本已变化/);
    await call('reviewPack', { ...review, expectedRevision: 2, accept: true });
    const short = await call('snapshot', { projectId, view: 'packs', memberId: worker.id });
    assert.equal(short.items[0].status, 'done');
    assert.equal(short.items[0].workload, 'heavy');
    assert.equal(Object.hasOwn(short.items[0], 'output'), false);
    const full = await call('snapshot', { projectId, packId: pack.id });
    assert.equal(full.output, 'v2/\n已修订');
    await call('snapshot', { projectId, view: 'all', memberId: worker.id }, true);
    const report = await call('report', { fromId: worker.id, text: '剑士完成', actorId: worker.id });
    assert.equal(report.reportHint, undefined);
    const verbose = '两组均为 staffed，未绑定 0。';
    const sent = await call('report', { fromId: worker.id, text: verbose, actorId: worker.id });
    assert.match(sent.reportHint, /已保存.*无需重发.*60 字/);
    const inbox = await call('inbox', { memberId: dept.leadId });
    assert.equal(inbox.items.filter((row) => row.text === verbose).length, 1);
    assert.equal(inbox.items.find((row) => row.id === sent.id).reportHint, undefined);
    assert(inbox.items.some((row) => row.id === report.id));
    assert(!(await call('inbox', { memberId: p.leadId })).items.some((row) => row.id === report.id));
    await call('readReports', { projectId, ids: [report.id], actorId: dept.leadId });
    assert(!(await call('inbox', { memberId: dept.leadId })).items.some((row) => row.id === report.id));
    const list = cli(['list']);
    assert.equal(list.status, 0, list.stderr);
    assert.equal(JSON.parse(list.stdout)[0].name, '中文 项目');
    const rename = cli(
      ['updateProject', '--stdin'],
      '\uFEFF' + JSON.stringify({ projectId, name: '更名后的项目' }),
    );
    assert.equal(rename.status, 0, rename.stderr);
    assert.equal((await call('snapshot', { projectId })).project.name, '更名后的项目');
    assert.equal(cli(['snapshot', JSON.stringify({ projectId })]).status, 0);
    assert.equal(cli(['snapshot', '{err']).status, 1);
    assert.equal(cli(['run']).status, 1);
    assert.equal(cli(['setLimits', '{"maxHeavy":3}']).status, 1);
    // A heavy package in project A must prevent a new one in project B,
    // even when the two clients are separate processes.
    const p2 = await call('createProject', { name: '转码' });
    const dep2 = await call('createDepartment', { projectId: p2.id, name: '视频' });
    const encoder = await call('createMember', { departmentId: dep2.id, name: '丙', role: '转码' });
    const render = await call('createPack', {
      projectId,
      title: '整套渲染',
      workload: 'heavy',
      assigneeId: worker.id,
    });
    await call('startPack', { packId: render.id, actorId: worker.id });
    const encode = cli([
      'createPack',
      JSON.stringify({ projectId: p2.id, title: '视频转码', workload: 'heavy', assigneeId: encoder.id }),
    ]);
    assert.equal(encode.status, 0, encode.stderr);
    const encodeArgs = { packId: JSON.parse(encode.stdout).id, actorId: encoder.id };
    const denied = cli(['startPack', JSON.stringify(encodeArgs)]);
    assert.equal(denied.status, 1);
    assert.match(denied.stderr, /暂时无法开始高负载任务/);
    const history = await call('heavyLog', { projectId: p2.id });
    assert.equal(history.total, 1);
    assert.equal(history.items[0].source, 'cli');
    assert.equal(history.items[0].checks[0].limits.activeHeavy, 1);
    assert.deepEqual(history.items[0].running, []);
    assert.ok(!JSON.stringify(history).includes(render.id));
    const pending = await call('snapshot', { projectId: p2.id, view: 'packs' });
    assert.equal(pending.items[0].status, 'todo');
    assert.equal(pending.items[0].workload, 'heavy');
    await call('blockPack', { packId: render.id, actorId: worker.id, reason: '已停止渲染，等待修订素材' });
    assert.equal(cli(['startPack', JSON.stringify(encodeArgs)]).status, 0);
    const later = await call('heavyLog', { projectId: p2.id });
    assert.deepEqual(later.counts, { rejected: 1, started: 1 });
    assert.ok(later.items[0].untilStartMs >= 0);
  } finally {
    child.stdin.end();
    const [code] = await exit;
    assert.equal(code, 0, stderr);
  }
});
