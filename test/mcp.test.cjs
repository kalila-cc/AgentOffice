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
  const cleanup = [];
  t.after(() => {
    for (const close of cleanup) close();
    for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(file + suffix, { force: true });
    fs.rmdirSync(dir);
  });
  return { file, cleanup, options: { windowsHide: true, env: { ...process.env, AGENTOFFICE_DB: file } } };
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
    assert.match(responses[2].result.instructions, /研发自检.*质量组一人.*上级只抽看/);
    const tool = (name) => tools.find((t) => t.name === name);
    assert.match(tool('createPack').description, /质量组一线.*勿另开/);
    assert.match(tool('createPack').description, /writeScope.*readOnlyScope/);
    assert.equal(tool('createPack').inputSchema.properties.writeScope.maxLength, 500);
    assert.equal(tool('updatePack').inputSchema.properties.readOnlyScope.maxLength, 500);
    assert.equal(tool('blockPack').inputSchema.properties.needsClarification.type, 'boolean');
    assert.match(tool('startPack').description, /直属主管确认.*不直接询问用户/);
    assert.match(tool('updatePack').description, /质量主管.*只改 reviewerId/);
    assert.match(tool('submitPack').inputSchema.properties.output.description, /版本.*证据.*未测/);
    assert.match(tool('reviewPack').description, /同版.*按风险.*小修.*上级只抽查/);
    assert.match(tool('updateMember').inputSchema.properties.note.description, /reviewPack.feedback/);
    assert.match(tool('report').description, /不层层签收/);
    assert.equal(tool('report').inputSchema.properties.completed.type, 'boolean');
    assert.match(tool('report').description, /仅项目负责人.*completed=true/);
    assert.match(responses[2].result.instructions, /新增职能优先独立建组.*后续新增成员.*不重复确认/);
    assert.match(tools.find((t) => t.name === 'updateDepartment').description, /原部门更名.*createDepartment/);
    assert.match(tools.find((t) => t.name === 'createDepartment').description, /职责一致.*独立性.*复用/);
    assert.match(tools.find((t) => t.name === 'createMember').description, /授权范围内.*不重复确认/);
    assert.match(responses[2].result.instructions, /建议设独立美术组.*discipline=art.*默认 high/);
    for (const name of ['createProject', 'updateProject']) {
      assert.equal(tools.find((t) => t.name === name).inputSchema.properties.hasDevelopment.type, 'boolean');
      assert.equal(tool(name).inputSchema.properties.hasArt.type, 'boolean');
    }
    for (const name of ['createDepartment', 'updateDepartment'])
      assert.deepEqual(tools.find((t) => t.name === name).inputSchema.properties.discipline.enum,
        ['auto', 'development', 'quality', 'architecture', 'art', 'other']);
    assert.match(tool('createMember').description, /美术组默认 high/);
    assert.equal(tools.length, 25);
    assert.deepEqual(tool('setProjectCover').inputSchema.required, ['projectId', 'actorId']);
    assert.equal(tool('setProjectCover').annotations.readOnlyHint, false);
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
  const progressSchema = discovery.tools.find((tool) => tool.name === 'progressPack').inputSchema;
  const progress = progressSchema.properties;
  assert.equal(progressSchema.required.includes('nextAction'), false);
  assert.match(progress.nextAction.description, /具体.*仅展示/);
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
    if (['workflow', 'worker', 'workload'].includes(topic)) {
      assert.match(content, /只写已完成的事.*等待放行/);
      assert.match(content, /nextAction/);
    }
    if (['workflow', 'reporting'].includes(topic)) assert.match(content, /1–2 句.*60 字/);
    if (['project', 'department', 'review', 'worker'].includes(topic)) {
      assert.match(content, /writeScope/);
      assert.match(content, /readOnlyScope/);
      assert.match(content, /直属主管/);
    }
    if (topic === 'worker') assert.match(content, /needsClarification[\s\S]*范围待确认 · /);
    if (topic === 'department') assert.match(content, /scopeRequestId.*updatePack/);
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
      assert.match(content, /美术组.*`high`/);
    }
    if (topic === 'project') assert.match(content, /hasArt:true.*discipline:"art".*status.art/);
    if (topic === 'department') assert.match(content, /"角色设计师","effort":"high"/);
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
      assert.match(content, /普通小修和例行收尾.*版本.*路径.*正式产物.*逐文件/);
    }
    if (['project', 'department', 'review', 'reporting', 'engineering'].includes(topic))
      assert.match(content, /抽看整体.*补验/);
    if (['engineering', 'review', 'worker'].includes(topic))
      assert.match(content, /质量组一人.*原任务|原任务.*质量组一人/);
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

test('完成通知只接收项目负责人明确标记的最终汇报，普通、紧急和成员汇报均不触发', (t) => {
  const { Store } = require('../core/store.cjs');
  const { invoke } = require('../bridge/tools.cjs');
  const { completionFeed } = require('../core/notifications.cjs');
  const { file, cleanup } = fixture(t);
  const db = new Store(file);
  const viewer = new Store(file, { readOnly: true });
  cleanup.push(() => viewer.close(), () => db.close());
  const a = db.call('createProject', { name: '夜航', leadName: '星河' });
  const b = db.call('createProject', { name: '渡口', leadName: '小舟' });
  const dept = db.call('createDepartment', { projectId: a.id, name: '绘制' });
  const worker = db.call('createMember', { departmentId: dept.id, role: '设计师', name: '阿青' });
  const send = (fromId, extra) => invoke(db, 'report', { actorId: fromId, fromId, text: '已完成', ...extra });
  const check = completionFeed(viewer.db);
  assert.match(invoke(db, 'status', { projectId: a.id, memberId: a.leadId }).delegation.completion, /completed=true/);
  for (const fromId of [dept.leadId, worker.id]) {
    send(fromId);
    const ordinary = send(fromId, { text: '【任务完成】已交付主管' });
    assert.equal(ordinary.text, '【任务完成】已交付主管');
    assert.equal(ordinary.completed, undefined);
    assert.throws(() => send(fromId, { completed: true }), /项目负责人/);
  }
  assert.throws(() => db.call('report', { fromId: a.leadId, text: '交付', completed: true }), /项目负责人/);
  assert.throws(() => send(a.leadId, { completed: true, actorId: dept.leadId }), /其他成员/);
  assert.throws(() => send(a.leadId, { completed: 'true' }), /类型/);
  assert.throws(() => send(a.leadId, { text: '【任务完成】' }), /汇报内容/);
  send(a.leadId, { level: 'urgent', text: '测试已完成，等待核对。' });
  send(a.leadId, { completed: false, text: '【任务完成】示例' });
  send(a.leadId, { text: '稍后才发【任务完成】' });
  const self = { actorId: a.leadId, memberId: a.leadId };
  const { activity } = invoke(db, 'updateMember', { ...self, activity: 'coordinate' });
  invoke(db, 'updateMember', { ...self, activity: 'finish', activityId: activity.id });
  assert.deepEqual(check(viewer.db), []);
  const r = send(a.leadId, { completed: true, text: '航线已验证。' });
  const other = send(b.leadId, { text: '【任务完成】 码头已交付。' });
  assert.equal(other.text, '码头已交付。');
  assert.deepEqual(check(viewer.db).map((n) => [n.projectName, n.ownerName, n.id]),
    [['夜航', '星河', r.id], ['渡口', '小舟', other.id]]);
  assert.deepEqual(check(viewer.db), []);
  assert.deepEqual(completionFeed(viewer.db)(viewer.db), []);
  const receipt = invoke(viewer, 'snapshot', { projectId: a.id, view: 'reports' }).items[0];
  assert.equal(receipt.completed, true);
  assert.equal(receipt.read, false);
  send(b.leadId, { completed: true });
  db.call('updateProject', { projectId: b.id, archived: true });
  assert.deepEqual(check(viewer.db), []);
});

test('通知跳过旧库记录，在原只读连接上识别 MCP 迁移后新增的完成汇报', (t) => {
  const { Store } = require('../core/store.cjs');
  const { completionFeed } = require('../core/notifications.cjs');
  const { file, cleanup } = fixture(t);
  const old = new Store(file);
  const { leadId } = old.call('createProject', { name: '雨巷' });
  const args = { actorId: leadId, fromId: leadId, text: '历史汇报' };
  old.call('report', args);
  old.db.exec('ALTER TABLE reports DROP COLUMN completed');
  const viewer = new Store(file, { readOnly: true });
  cleanup.push(() => viewer.close());
  const check = completionFeed(viewer.db);
  old.call('report', args);
  assert.deepEqual(check(viewer.db), []);
  old.close();
  const db = new Store(file);
  cleanup.push(() => db.close());
  db.call('report', { ...args, text: '新汇报', completed: true });
  assert.deepEqual(check(viewer.db).map((r) => r.text), ['新汇报']);
});

test('封面通过 MCP 导入原图，读取只返回元数据，重复设置与清除不重复记录', (t) => {
  const { Store } = require('../core/store.cjs');
  const { server } = require('../bridge/mcp.cjs');
  const { file, cleanup } = fixture(t);
  const db = new Store(file);
  const rpc = server(db);
  const read = new Store(file, { readOnly: true });
  const imagePath = path.join(path.dirname(file), '本机 封面.png');
  cleanup.push(() => {
    read.close();
    rpc.close();
    fs.rmSync(imagePath, { force: true });
  });
  const call = (name, args) => {
    const response = rpc.receive(JSON.stringify({
      jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args },
    })).result;
    if (response.isError) throw Error(response.content[0].text);
    return JSON.parse(response.content[0].text);
  };
  rpc.receive(JSON.stringify(init('2025-11-25')));
  rpc.receive(JSON.stringify(ready));
  const p = call('createProject', { name: '测试图片' });
  const other = call('createProject', { name: '其他项目' });
  const dept = call('createDepartment', { projectId: p.id, name: '制作' });
  const who = { projectId: p.id, actorId: p.leadId };
  const set = (args) => call('setProjectCover', { ...who, ...args });
  const snapshot = () => call('snapshot', { projectId: p.id, view: 'all' });
  const original = fs.readFileSync(path.resolve(__dirname, '../icon.png'));
  const imageBase64 = original.toString('base64');
  fs.writeFileSync(imagePath, original);
  const first = set({ imagePath });
  assert.equal(first.changed, true);
  assert.equal(first.cover.mimeType, 'image/png');
  assert.equal(first.cover.bytes, original.length);
  fs.unlinkSync(imagePath);
  const before = snapshot();
  assert.deepEqual(before.project.cover, first.cover);
  assert.deepEqual(call('list', {}).find((row) => row.id === p.id).cover, first.cover);
  assert.equal(call('list', {}).find((row) => row.id === other.id).cover, undefined);
  assert.ok(!JSON.stringify([first, before, call('list', {})]).includes('本机 封面'));
  assert.ok(!JSON.stringify([first, before, call('list', {})]).includes(imageBase64.slice(0, 50)));
  assert.deepEqual(Buffer.from(read.coverImage(p.id, first.cover.revision).image), original);
  assert.equal(read.coverImage(other.id, first.cover.revision), undefined);
  assert.throws(() => read.call('setProjectCover', { ...who, clear: true }), /仅支持查看/);
  assert.equal(set({ imageBase64: 'data:image/png;base64,' + imageBase64 }).changed, false);
  assert.throws(() => call('setProjectCover', { projectId: p.id, clear: true }), /actorId/);
  for (const actorId of [other.leadId, dept.leadId])
    assert.throws(() => set({ actorId, imagePath }), /负责人/);
  assert.throws(() => set({}), /三选一|选一种/);
  assert.throws(() => set({ clear: true, imagePath }), /选一种/);
  assert.throws(() => set({ imageBase64, imagePath }), /选一种/);
  assert.throws(() => set({ imagePath }), /无法读取/);
  for (const file of ['https://example.invalid/file.png', '//server/share/path.png', './file.png'])
    assert.throws(() => set({ imagePath: file }), /绝对路径/);
  assert.throws(() => set({ imageBase64: 'not base64!' }), /编码/);
  assert.throws(() => set({ imageBase64: 'data:image/jpeg;base64,' + imageBase64 }), /格式/);
  assert.throws(() => set({ imageBase64: Buffer.from('<svg/>').toString('base64') }), /图片/);
  assert.throws(() => set({ imageBase64: original.subarray(0, 64).toString('base64') }), /图片/);
  const large = Buffer.from(original);
  large.writeUInt32BE(8193, 16);
  large.writeUInt32BE(require('node:zlib').crc32(large.subarray(12, 29)), 29);
  assert.throws(() => set({ imageBase64: large.toString('base64') }), /尺寸/);
  fs.writeFileSync(imagePath, original);
  fs.truncateSync(imagePath, 8 * 1024 * 1024 + 1);
  assert.throws(() => set({ imagePath }), /8 MiB/);
  assert.deepEqual(snapshot().events, before.events);
  assert.deepEqual(snapshot().project.cover, first.cover);
  const second = set({ imageBase64: fs.readFileSync(path.resolve(__dirname, '../docs/team.png'), 'base64') });
  assert.notEqual(second.cover.revision, first.cover.revision);
  assert.equal(read.coverImage(p.id, first.cover.revision), undefined);
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM projectCovers').get().n, 1);
  call('updateProject', { ...who, archived: true });
  assert.throws(() => set({ clear: true }), /已归档/);
  call('updateProject', { ...who, archived: false });
  assert.equal(set({ clear: true }).cover, null);
  assert.equal(set({ clear: true }).changed, false);
  assert.equal(snapshot().project.cover, undefined);
  assert.equal(read.coverImage(p.id, second.cover.revision), undefined);
});

test('旧库先由桌面只读打开，MCP 增加封面表后当前窗口可读', (t) => {
  const { Store } = require('../core/store.cjs');
  const { file, cleanup } = fixture(t);
  const seed = new Store(file);
  const p = seed.call('createProject', { name: '无封面表' });
  seed.db.exec('DROP TABLE projectCovers');
  seed.close();
  const reader = new Store(file, { readOnly: true });
  cleanup.push(() => reader.close());
  assert.equal(reader.call('list')[0].cover, undefined);
  assert.equal(reader.call('snapshot', { projectId: p.id }).project.cover, undefined);
  const writer = new Store(file);
  cleanup.push(() => writer.close());
  const { cover } = writer.call('setProjectCover', {
    projectId: p.id, actorId: p.leadId, imagePath: path.resolve(__dirname, '../icon.png'),
  });
  assert.deepEqual(reader.call('list')[0].cover, cover);
  assert.deepEqual(reader.call('snapshot', { projectId: p.id }).project.cover, cover);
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
      writeScope: '剑士动作目录',
      readOnlyScope: '角色原画',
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
      actorId: dept.leadId,
      writeScope: '渲染输出',
      readOnlyScope: '原画',
      workload: 'heavy',
      assigneeId: worker.id,
    });
    await call('startPack', { packId: render.id, actorId: worker.id });
    const encode = cli([
      'createPack',
      JSON.stringify({ projectId: p2.id, title: '视频转码', workload: 'heavy', assigneeId: encoder.id,
        actorId: dep2.leadId, writeScope: '转码输出', readOnlyScope: '原片' }),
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
