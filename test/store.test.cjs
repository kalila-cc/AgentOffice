'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { Store } = require('../core/store.cjs');

const fixed = ({ maxHeavy, activeHeavy }) => ({ maxHeavy: maxHeavy || 1, activeHeavy });
function fixture(t, dbPath = ':memory:', capacity = fixed) {
  const db = new Store(dbPath, { capacity });
  t.after(() => db.close());
  const call = db.call.bind(db);
  const project = call('createProject', { name: '风铃', leadName: 'A', sessionId: 'session-a' });
  const projectId = project.id;
  const dept = call('createDepartment', { projectId, name: '美术部', leadName: 'B', sessionId: 'session-b' });
  const worker = (name) => call('createMember', { departmentId: dept.id, role: '角色美术', name });
  const c = worker('C'),
    d = worker('D');
  const pack = (assigneeId = c.id, extra = {}) =>
    call('createPack', { projectId, assigneeId, title: '完整动作', ...extra });
  const snapshot = () => call('snapshot', { projectId });
  return { db, call, project, projectId, dept, c, d, pack, snapshot };
}

test('示例项目的所有交付物都由一线成员制作，主管验收', (t) => {
  const db = new Store(':memory:', { capacity: fixed });
  t.after(() => db.close());
  require('../demo.cjs')(db);
  const { members, packs, departments } = db.call('snapshot', { projectId: db.call('list')[0].id });
  const art = departments.find((d) => d.discipline === 'art');
  assert.deepEqual(members.filter((m) => m.departmentId === art.id).map((m) => m.effort), Array(4).fill('high'));
  const kinds = new Map(members.map((m) => [m.id, m.kind]));
  assert.ok(packs.length > 0);
  for (const item of packs) {
    assert.equal(kinds.get(item.assigneeId), 'worker');
    assert.equal(kinds.get(item.reviewerId), 'lead');
  }
});

test('独立会话补位只允许首个绑定，重复登记不写事件，过期请求不能覆盖会话或资料', (t) => {
  const { call, c, d, dept, snapshot } = fixture(t);
  const args = { actorId: dept.leadId, memberId: c.id, expectedSessionId: '', sessionId: 'new-thread' };
  const first = call('updateMember', args);
  assert.equal(first.sessionId, 'new-thread');
  const before = snapshot();
  assert.deepEqual(call('updateMember', { ...args, actorId: c.id }), first);
  assert.throws(() => call('updateMember', { ...args, sessionId: 'other', role: 'stale' }), /会话已变更/);
  assert.throws(() => call('updateMember', { ...args, actorId: d.id }), /仅负责人/);
  assert.throws(() => call('updateMember', { memberId: c.id, expectedSessionId: '' }), /同时传入/);
  assert.deepEqual(snapshot(), before);
  assert.equal(
    call('updateMember', { ...args, expectedSessionId: 'new-thread', sessionId: 'replaced' }).sessionId,
    'replaced',
  );
});

test('职责、同岗并行、会话绑定、负责人创建失败时原子回滚', (t) => {
  const { call, project, projectId, dept, c, d, snapshot } = fixture(t);
  assert.equal(project.maxActive, 4);
  assert.deepEqual(
    snapshot().members.map((m) => [m.name, m.kind, m.effort, m.status]),
    [
      ['A', 'project', 'high', 'idle'],
      ['B', 'lead', 'high', 'idle'],
      ['C', 'worker', 'xhigh', 'idle'],
      ['D', 'worker', 'xhigh', 'idle'],
    ],
  );
  assert.equal(dept.leadId, snapshot().members[1].id);
  assert.equal(c.role, d.role);
  const original = snapshot();
  assert.throws(
    () => call('createDepartment', { projectId, name: '动画部', sessionId: ' session-a ' }),
    /会话已绑定/,
  );
  assert.throws(() => call('createDepartment', { projectId, name: '美术部' }), /同名部门/);
  assert.throws(() => call('createProject', { name: '另一个', sessionId: 'session-b' }), /会话已绑定/);
  assert.throws(
    () => call('createMember', { departmentId: dept.id, role: '动画师', name: 'X', effort: 'unknown' }),
    /推理强度/,
  );
  assert.throws(() => call('createProject', { name: '测试', maxActive: 0 }), /最多同时工作的人数/);
  assert.deepEqual(snapshot(), original);
  assert.deepEqual(call('list'), [project]);
  call('updateMember', { memberId: c.id, sessionId: 'session-c', effort: 'medium' });
  assert.throws(() => call('updateMember', { memberId: d.id, sessionId: 'session-c' }), /会话已绑定/);
  call('updateMember', { memberId: c.id, sessionId: '' });
  assert.equal(call('updateMember', { memberId: d.id, sessionId: 'session-c' }).sessionId, 'session-c');
  const info = call('updateDepartment', {
    departmentId: dept.id,
    actorId: dept.leadId,
    name: '美术与特效部',
    description: '统一风格',
  });
  assert.equal(info.name, '美术与特效部');
  assert.equal(info.description, '统一风格');
  call('updateDepartment', { departmentId: dept.id, actorId: project.leadId, description: '首章统一风格' });
  assert.equal(snapshot().events[0].memberId, dept.leadId);
});

test('任务分配与调岗保持负责人关系，依赖图不能循环，前置任务验收后才允许下游执行', (t) => {
  const { call, projectId, project, dept, c, d, pack } = fixture(t);
  const one = pack(),
    two = pack(d.id, { dependsOn: [one.id, one.id] }),
    three = pack(c.id, { dependsOn: [two.id] });
  assert.equal(one.reviewerId, dept.leadId);
  assert.throws(() => pack(project.leadId), /一线成员/);
  assert.throws(() => pack(dept.leadId), /一线成员/);
  assert.deepEqual(two.dependsOn, [one.id]);
  assert.throws(() => call('updatePack', { packId: one.id, dependsOn: [three.id] }), /循环/);
  assert.throws(() => call('updatePack', { packId: one.id, dependsOn: [one.id] }), /依赖自身/);
  assert.throws(() => call('updatePack', { packId: one.id, reviewerId: c.id }), /验收自己/);
  assert.equal(call('getPack', { packId: one.id }).reviewerId, dept.leadId);
  assert.throws(() => call('startPack', { packId: two.id }), /前置/);
  const dep2 = call('createDepartment', { projectId, name: '研发' });
  call('updateMember', { memberId: d.id, departmentId: dep2.id, actorId: project.leadId });
  assert.equal(call('getPack', { packId: two.id }).reviewerId, dep2.leadId);
  assert.throws(() => call('updateMember', { memberId: dept.leadId, departmentId: dep2.id }), /负责人不能调岗/);
  call('startPack', { packId: one.id });
  assert.throws(() => call('updateMember', { memberId: c.id, departmentId: dep2.id }), /不能调岗/);
  assert.throws(() => call('updatePack', { packId: one.id, title: '新任务' }), /不可编辑/);
  call('submitPack', { packId: one.id, output: '初版' });
  assert.throws(() => call('startPack', { packId: two.id }), /前置/);
  call('reviewPack', { packId: one.id, accept: true });
  assert.equal(call('startPack', { packId: two.id }).status, 'working');
});

test('进度、暂停、重新开始、退回修改、版本记录与独立验收', (t) => {
  const { call, dept, c, d, pack, snapshot } = fixture(t);
  const { id: packId } = pack();
  const actorId = c.id;
  const status = () => snapshot().members.find((m) => m.id === c.id).status;
  assert.throws(() => call('submitPack', { packId, output: 'x' }), /先开始/);
  assert.throws(() => call('startPack', { packId, actorId: d.id }), /仅执行人/);
  assert.throws(() => call('startPack', { packId, expectedAssigneeId: d.id }), /执行人已变更/);
  assert.throws(() => call('startPack', { packId, expectedSessionId: 'session-a' }), /会话已变更/);
  call('startPack', { packId, actorId, expectedAssigneeId: actorId, expectedSessionId: '' });
  assert.equal(status(), 'working');
  call('updateMember', { memberId: c.id, sessionId: 'thread-1' });
  assert.throws(() => call('updateMember', { memberId: c.id, sessionId: 'thread-2' }), /不能更换/);
  assert.throws(() => call('updateMember', { memberId: c.id, status: 'sleeping' }), /请先提交/);
  assert.throws(() => call('progressPack', { packId, progress: 100 }), /99/);
  assert.equal(call('progressPack', { packId, actorId, progress: 42, note: '样张就绪' }).progress, 42);
  assert.throws(() => call('blockPack', { packId, reason: ' ' }), /受阻原因/);
  assert.equal(call('blockPack', { packId, reason: '等待定稿', expectedSessionId: 'thread-1' }).status, 'blocked');
  assert.equal(status(), 'waiting');
  assert.equal(call('startPack', { packId }).progress, 42);
  assert.throws(() => call('submitPack', { packId, output: ' ' }), /交付成果/);
  assert.throws(() => call('submitPack', { packId, output: 'v1', expectedSessionId: '' }), /会话已变更/);
  const v1 = call('submitPack', { packId, actorId, output: 'v1' });
  assert.deepEqual([v1.revision, v1.progress, v1.status], [1, 99, 'review']);
  assert.equal(status(), 'waiting');
  assert.throws(() => call('reviewPack', { packId, accept: true, actorId }), /仅指定验收人/);
  assert.throws(() => call('reviewPack', { packId, accept: false }), /退回原因/);
  const redo = call('reviewPack', { packId, actorId: dept.leadId, accept: false, feedback: '修复接缝' });
  assert.equal(redo.status, 'rework');
  assert.equal(status(), 'waiting');
  call('startPack', { packId, actorId });
  const v2 = call('submitPack', { packId, actorId, output: 'v2' });
  assert.equal(v2.revision, 2);
  const done = call('reviewPack', { packId, accept: true, actorId: dept.leadId });
  assert.deepEqual([done.status, done.progress, done.output], ['done', 100, 'v2']);
  assert.equal(status(), 'sleeping');
  assert.throws(() => call('startPack', { packId }), /只有待开始/);
  const events = snapshot()
    .events.filter((e) => e.packId === packId)
    .map((e) => e.text)
    .join('/');
  assert.match(events, /通过验收.*v2.*修复接缝.*v1.*等待定稿.*样张就绪/);
});

test('一人仅执行一个任务，先前任务验收不改变正在执行其他任务的状态', (t) => {
  const { call, projectId, c, d, pack, snapshot } = fixture(t);
  const first = pack(),
    another = pack(),
    other = pack(d.id);
  call('updateProject', { projectId, maxActive: 1 });
  call('startPack', { packId: first.id });
  assert.throws(() => call('startPack', { packId: another.id }), /其他任务/);
  assert.throws(() => call('startPack', { packId: other.id }), { code: 'AO_PROJECT_LIMIT', message: /人同时工作/ });
  assert.throws(() => call('updateMember', { memberId: d.id, status: 'working' }), {
    code: 'AO_PROJECT_LIMIT',
    message: /人同时工作/,
  });
  call('submitPack', { packId: first.id, output: 'ready' });
  call('startPack', { packId: another.id });
  call('reviewPack', { packId: first.id, accept: true });
  assert.equal(snapshot().members.find((m) => m.id === c.id).status, 'working');
  call('updateProject', { projectId, maxActive: 2 });
  call('startPack', { packId: other.id });
  assert.throws(() => call('updateProject', { projectId, maxActive: 1 }), /低于/);
  assert.throws(() => call('updateProject', { projectId, archived: true }), /归档/);
});

test('分级汇报、批量已读与失败回滚，不唤醒空闲负责人', (t) => {
  const { call, projectId, project, dept, c, d, snapshot } = fixture(t);
  const memberId = dept.leadId,
    actorId = memberId;
  call('updateMember', { memberId, status: 'sleeping' });
  const r1 = call('report', { fromId: c.id, text: '1' }),
    r2 = call('report', { fromId: d.id, text: '2', level: 'important' });
  assert.equal(r1.toId, memberId);
  assert.equal(r1.level, 'normal');
  const r3 = call('report', { fromId: memberId, text: '3', level: 'urgent' });
  assert.equal(r3.toId, project.leadId);
  const r4 = call('report', { fromId: project.leadId, text: '4' });
  assert.equal(r4.toId, null);
  assert.equal(snapshot().members.find((m) => m.id === memberId).status, 'sleeping');
  assert.deepEqual(call('snapshot', { projectId, executionOnly: true }), {
    ...snapshot(),
    reports: [],
    events: [],
  });
  assert.throws(() => call('report', { fromId: project.leadId, actorId, text: 'x' }), /其他成员/);
  assert.throws(() => call('inbox', { memberId, actorId: d.id }), /收件箱/);
  const before = snapshot().events.length;
  assert.throws(() => call('readReports', { projectId, ids: [r1.id, r3.id], actorId }), /仅收件人/);
  assert.equal(snapshot().events.length, before);
  assert.deepEqual(call('inbox', { memberId, actorId }), [r2, r1]);
  assert.deepEqual(call('readReports', { projectId, ids: [r1.id, r1.id, r2.id], actorId }), { count: 2 });
  assert.deepEqual(call('readReports', { projectId, ids: [r1.id, r2.id], actorId }), { count: 0 });
  assert.deepEqual(call('inbox', { memberId }), []);
  assert.deepEqual(
    snapshot().reports.map((r) => r.read),
    [false, false, true, true],
  );
  assert.equal(snapshot().events.length, before + 1);
  assert.equal(snapshot().events[0].memberId, memberId);
  assert.match(snapshot().events[0].text, /2 条汇报.*已读/);
  assert.deepEqual(call('readReports', { projectId, ids: [r1.id, r3.id, r4.id] }), { count: 2 });
  const latest = snapshot().events;
  assert.equal(latest.length, before + 3);
  assert.deepEqual(
    latest.slice(0, 2).map((e) => e.memberId),
    [null, project.leadId],
  );
  assert.match(latest[0].text, /用户.*1 条汇报.*已读/);
});

test('快照按需在同一事务中读取负载，默认不采样', (t) => {
  let scans = 0;
  const { db, call, projectId, pack, snapshot } = fixture(t, ':memory:', (args) => {
    assert.equal(db.db.isTransaction, true);
    scans++;
    return { ...fixed(args), reason: '采样' };
  });
  assert.equal(Object.hasOwn(snapshot(), 'limits'), false);
  assert.equal(scans, 0);
  const w = pack(undefined, { workload: 'heavy' });
  call('startPack', { packId: w.id });
  const full = call('snapshot', { projectId, includeLimits: true });
  assert.deepEqual(full.limits, { maxHeavy: 1, activeHeavy: 1, reason: '采样' });
  assert.equal(full.packs[0].status, 'working');
  assert.deepEqual(call('snapshot', { projectId, executionOnly: true, includeLimits: true }), {
    ...full,
    reports: [],
    events: [],
  });
  assert.equal(scans, 3);
});

test('跨项目及越权操作受限，归档状态保护数据', (t) => {
  const { call, projectId, project, dept, c, d, pack, snapshot } = fixture(t);
  const other = call('createProject', { name: '别的项目' });
  const another = call('createDepartment', { name: '别的部门', projectId: other.id });
  const outsider = call('createMember', { departmentId: another.id, name: '外部', role: '制作' });
  const ownPack = pack();
  assert.deepEqual(call('list', { actorId: dept.leadId }), [project]);
  assert.throws(() => call('snapshot', { projectId, actorId: other.leadId }), /不属于/);
  assert.throws(() => call('updateProject', { projectId, name: 'x', actorId: dept.leadId }), /负责人/);
  assert.throws(() => call('createDepartment', { projectId, name: 'X', actorId: c.id }), /项目负责人/);
  assert.throws(() => call('updateMember', { memberId: c.id, departmentId: another.id }), /不属于/);
  assert.throws(() => call('updateMember', { memberId: d.id, actorId: c.id, name: 'X' }), /负责人/);
  assert.throws(() => call('updatePack', { packId: ownPack.id, assigneeId: another.leadId }), /不属于/);
  assert.throws(() => pack(c.id, { reviewerId: other.leadId }), /不属于/);
  assert.throws(() => pack(c.id, { actorId: c.id }), /仅负责人/);
  assert.throws(
    () => call('createPack', { projectId: other.id, title: 'x', assigneeId: outsider.id, dependsOn: [ownPack.id] }),
    /不属于/,
  );
  call('updateProject', { projectId, archived: true });
  assert.throws(() => call('startPack', { packId: ownPack.id }), /归档/);
  assert.throws(() => call('report', { fromId: c.id, text: 'x' }), /归档/);
  assert.equal(snapshot().project.archived, true);
  assert.equal(call('updateProject', { projectId, archived: false }).archived, false);
});

function diskFixture(t) {
  const dir = fs.mkdtempSync(path.join(__dirname, '.office-test-'));
  const file = path.join(dir, '并发事务.sqlite');
  const state = fixture(t, file);
  t.after(() => {
    for (const suffix of ['', '-shm', '-wal']) if (fs.existsSync(file + suffix)) fs.unlinkSync(file + suffix);
    fs.rmdirSync(dir);
  });
  return { ...state, file };
}
test('旧库只读打开时按历史记录恢复主管及成员状态，不回写状态或增加事件', (t) => {
  const { db, call, file, projectId, dept, project, c, d, pack } = diskFixture(t);
  const other = call('createDepartment', { projectId, name: '架构组' });
  const self = { actorId: other.leadId, memberId: other.leadId };
  const { activity } = call('updateMember', { ...self, activity: 'report' });
  call('updateMember', { ...self, activity: 'finish', activityId: activity.id });
  const { id: packId } = pack();
  call('startPack', { packId });
  call('submitPack', { packId, output: '初稿' });
  call('reviewPack', { packId, accept: true });
  db.db.exec("UPDATE members SET status='idle'; DROP TABLE memberActivities");
  const events = db.db.prepare('SELECT count(*) n FROM events').get().n;
  const reader = new Store(file, { readOnly: true, capacity: fixed });
  try {
    const states = () => Object.fromEntries(reader.call('snapshot', { projectId }).members.map((m) => [m.id, m.status]));
    assert.deepEqual(states(), {
      [project.leadId]: 'sleeping', [dept.leadId]: 'sleeping', [other.leadId]: 'sleeping',
      [c.id]: 'sleeping', [d.id]: 'idle',
    });
    assert.equal(reader.db.prepare('SELECT total_changes() n').get().n, 0);
    assert.equal(db.db.prepare("SELECT count(*) n FROM members WHERE status<>'idle'").get().n, 0);
    assert.equal(db.db.prepare('SELECT count(*) n FROM events').get().n, events);
  } finally { reader.close(); }
});

test('动态并行兼容旧库，默认四人自动调节，保留旧自定义值及升级后手动设置的四人', (t) => {
  const { db, file, projectId, call } = diskFixture(t);
  const manual = call('createProject', { name: '手动', maxActive: 2 });
  db.db.exec('ALTER TABLE projects DROP COLUMN autoActive; DROP TABLE officePressure');
  db.close();
  const read = new Store(file, { readOnly: true });
  try {
    assert.equal(read.call('list').find((p) => p.id === projectId).autoActive, true);
    assert.equal(read.call('getLimits', { projectId: manual.id }).project.manual, 2);
    assert.equal(read.db.prepare("SELECT 1 FROM sqlite_master WHERE name='officePressure'").get(), undefined);
  } finally {
    read.close();
  }
  const updated = new Store(file);
  try {
    assert.equal(updated.call('snapshot', { projectId }).project.autoActive, true);
    updated.call('updateProject', { projectId, maxActive: 4 });
  } finally {
    updated.close();
  }
  const next = new Store(file, { readOnly: true });
  try {
    assert.equal(next.call('getLimits', { projectId }).project.manual, 4);
    assert.equal(next.call('getLimits', { projectId: manual.id }).project.manual, 2);
  } finally {
    next.close();
  }
});

test('动态并行共享整机名额和近期采样，两个项目不能重复使用最后一个名额', (t) => {
  const { db, file, projectId, call, pack } = diskFixture(t);
  const other = call('createProject', { name: '第二个项目' });
  const dep = call('createDepartment', { projectId: other.id, name: '美术' });
  const m = call('createMember', { departmentId: dep.id, name: '甲', role: '美术' });
  const w = call('createPack', { projectId: other.id, title: '测试', assigneeId: m.id });
  const a = pack();
  const peer = new Store(file);
  try {
    const at = Date.now();
    const samples = [8000, 6000, 4000, 2000, 0].map((age) => ({
      at: at - age,
      freeGB: 24,
      cpuWindow: { rawCpuPct: 16, at: at - age, sampleMs: 2000 },
    }));
    db.db.prepare('UPDATE officePressure SET at=?,samples=?').run(at, JSON.stringify(samples));
    const limits = peer.call('getLimits', { projectId: other.id });
    assert.equal(limits.window.count, 5);
    const sensor = peer.capacity;
    peer.capacity = (input, points) => ({
      ...sensor(input, points),
      workers: {
        active: input.active,
        available: Math.max(0, 1 - input.active),
        max: 1,
        reason: '整机名额已用完',
      },
    });
    call('startPack', { packId: a.id });
    assert.equal(peer.call('getLimits', { projectId: other.id }).project.available, 0);
    assert.throws(() => peer.call('startPack', { packId: w.id }), /整机名额/);
    call('blockPack', { packId: a.id, reason: '等待' });
    assert.equal(peer.call('startPack', { packId: w.id }).status, 'working');
    assert.equal(peer.call('getLimits', { projectId }).project.available, 0);
  } finally {
    peer.close();
  }
});

test('研发标记兼容旧库，只读时不迁移，写入后持久保存已有部门职能', (t) => {
  const { db, file, projectId, project, dept } = diskFixture(t);
  db.db.exec('ALTER TABLE projects DROP COLUMN hasDevelopment; ALTER TABLE departments DROP COLUMN discipline');
  db.close();
  const read = () => {
    const view = new Store(file, { readOnly: true, capacity: fixed });
    try {
      return view.call('snapshot', { projectId });
    } finally {
      view.close();
    }
  };
  assert.equal(read().departments[0].discipline, undefined);
  const next = new Store(file, { capacity: fixed });
  try {
    const old = next.call('snapshot', { projectId });
    assert.equal(old.project.hasDevelopment, undefined);
    assert.equal(old.departments[0].discipline, 'auto');
    next.call('updateProject', { projectId, actorId: project.leadId, hasDevelopment: true });
    next.call('updateDepartment', { departmentId: dept.id, actorId: project.leadId, discipline: 'other' });
  } finally {
    next.close();
  }
  const after = read();
  assert.equal(after.project.hasDevelopment, true);
  assert.equal(after.departments[0].id, dept.id);
  assert.equal(after.departments[0].discipline, 'other');
  assert.equal(after.members.length, 4);
});

test('旧版部门职能约束可升级为美术，保留其他部门、绑定、档位和在途任务', (t) => {
  const { db, call, file, projectId, dept, c, pack } = diskFixture(t);
  call('createDepartment', { projectId, name: '研发组', discipline: 'development' });
  call('updateMember', { memberId: c.id, sessionId: 'original-session' });
  call('startPack', { packId: pack().id });
  db.db.exec(`
    ALTER TABLE projects DROP COLUMN hasArt;
    ALTER TABLE departments DROP COLUMN discipline;
    ALTER TABLE departments ADD COLUMN discipline TEXT NOT NULL DEFAULT 'auto'
      CHECK(discipline IN ('auto','development','quality','architecture','other'));
    UPDATE departments SET discipline=CASE name WHEN '研发组' THEN 'development' ELSE 'other' END;
  `);
  db.close();
  const reader = new Store(file, { readOnly: true, capacity: fixed });
  const snapshot = () => reader.call('snapshot', { projectId });
  try {
    const original = snapshot();
    assert.equal(original.project.hasArt, undefined);
    const writer = new Store(file, { capacity: fixed });
    try {
      assert.deepEqual(snapshot(), original);
      writer.call('updateDepartment', { departmentId: dept.id, discipline: 'art' });
      writer.call('updateProject', { projectId, hasArt: true });
      assert.deepEqual(writer.db.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { writer.close(); }
    const again = new Store(file, { capacity: fixed });
    again.close();
    const upgraded = snapshot();
    assert.equal(upgraded.project.hasArt, true);
    assert.deepEqual(upgraded.departments.map((d) => d.discipline), ['art', 'development']);
    assert.deepEqual(upgraded.members, original.members);
    assert.deepEqual(upgraded.packs, original.packs);
  } finally { reader.close(); }
});

test('桌面只读连接不建库、迁移或写入，可持续读取其他进程的更新', (t) => {
  const { db, call, projectId, file, c, pack } = diskFixture(t);
  const missing = path.join(path.dirname(file), 'missing', 'empty.sqlite');
  assert.throws(() => new Store(missing, { readOnly: true }));
  assert.equal(fs.existsSync(path.dirname(missing)), false);
  db.db.exec(
    'DROP VIEW currentContext; DROP TABLE officeLimits; DROP TABLE heavyStarts; DROP INDEX heavy_work; ALTER TABLE packs DROP COLUMN workload',
  );
  const view = new Store(file, { readOnly: true, capacity: fixed });
  try {
    const snapshot = () => view.call('snapshot', { projectId, includeContext: true, includeLimits: true });
    assert.deepEqual(snapshot().context, []);
    assert.equal(view.call('heavyLog', { projectId }).total, 0);
    assert.equal(snapshot().limits.activeHeavy, 0);
    assert.equal(db.db.prepare("SELECT 1 FROM sqlite_master WHERE name='officeLimits'").get(), undefined);
    assert.equal(db.db.prepare("SELECT 1 FROM sqlite_master WHERE name='currentContext'").get(), undefined);
    assert.throws(() => view.call('updateMember', { memberId: c.id, name: '写入' }), /仅支持查看/);
    assert.throws(() => view.call('setLimits', { maxHeavy: 2 }), /仅支持查看/);
    assert.throws(() => view.db.exec("UPDATE members SET name='写入'"), /readonly/i);
    const writer = new Store(file);
    writer.close();
    call('saveContext', { projectId, title: '开发约定', content: '原文' });
    assert.equal(snapshot().context[0].content, '原文');
    const task = pack(c.id, { workload: 'heavy' });
    call('startPack', { packId: task.id });
    assert.equal(snapshot().packs[0].status, 'working');
    assert.equal(view.call('heavyLog', { projectId, onlyRejected: false }).items[0].outcome, 'started');
    assert.equal(snapshot().limits.activeHeavy, 1);
    assert.equal(snapshot().members.find((m) => m.id === c.id).name, c.name);
  } finally {
    view.close();
  }
});

async function raceStarts(file, w1, w2) {
  const script = `
    const {Store,defaultDbPath}=require(process.argv[1]);
    if (defaultDbPath()!==process.env.AGENTOFFICE_DB) throw new Error('invalid DB path');
    const db=new Store(undefined,{capacity:${fixed.toString()}});
    try {
      const w=db.call('startPack',{packId:process.argv[2]});
      process.stdout.write('started');
    } catch(e) {
      if (!['AO_PROJECT_LIMIT','AO_HEAVY_LIMIT'].includes(e.code)) throw e;
      process.stdout.write('limited');
    } finally { db.close(); }
  `;
  const outcomes = await Promise.allSettled(
    [w1, w2].map((w) =>
      promisify(execFile)(
        process.execPath,
        ['--no-warnings', '-e', script, require.resolve('../core/store.cjs'), w.id],
        { env: { ...process.env, AGENTOFFICE_DB: file }, windowsHide: true, timeout: 20000 },
      ),
    ),
  );
  for (const result of outcomes) if (result.status === 'rejected') throw result.reason;
  assert.deepEqual(outcomes.map((v) => v.value.stdout).sort(), ['limited', 'started']);
}

test('分阶段升级兼容旧库的在途任务，首次只读查看不改表', (t) => {
  const { db, file, call, pack, projectId, dept, c, d } = diskFixture(t);
  const running = pack(c.id);
  const waiting = pack(d.id, { workload: 'heavy' });
  const args = { packId: running.id, actorId: c.id };
  call('startPack', args);
  const original = call('progressPack', { ...args, progress: 42 });
  db.db.exec('ALTER TABLE packs DROP COLUMN phase; ALTER TABLE packs DROP COLUMN phases');
  db.close();
  const view = new Store(file, { readOnly: true, capacity: fixed });
  try {
    const snapshot = view.call('snapshot', { projectId, includeLimits: true });
    assert.deepEqual(snapshot.packs.find((x) => x.id === running.id), original);
    assert.equal(view.db.prepare("SELECT 1 FROM pragma_table_info('packs') WHERE name='phase'").get(), undefined);
  } finally {
    view.close();
  }
  const upgraded = new Store(file, { capacity: fixed });
  try {
    assert.deepEqual(upgraded.call('getPack', args), original);
    const plan = { actorId: dept.leadId, phases: ['analysis', 'build'] };
    assert.throws(() => upgraded.call('updatePack', { ...plan, packId: running.id }), /不可编辑/);
    assert.equal(upgraded.call('updatePack', { ...plan, packId: waiting.id }).phase, 'analysis');
    assert.equal(upgraded.call('submitPack', { ...args, output: '原任务交付' }).status, 'review');
  } finally {
    upgraded.close();
  }
});

test('分阶段基准测试跨项目隔离，其他项目可只读分析，实测受阻后恢复开发', (t) => {
  const { call, dept, pack, c, d, projectId } = fixture(t);
  const dev = pack(c.id);
  const quiet = pack(d.id, { actorId: dept.leadId, phases: ['analysis', 'report'] });
  const other = call('createProject', { name: '基准采样' });
  const team = call('createDepartment', { projectId: other.id, name: '架构组', leadName: '架构主管' });
  const worker = call('createMember', { departmentId: team.id, role: '实测', name: '采样员' });
  const measure = call('createPack', {
    projectId: other.id, title: '独立实测', assigneeId: worker.id, actorId: team.leadId, phases: ['benchmark'],
  });
  const args = { packId: measure.id, actorId: worker.id };
  call('startPack', args);
  assert.equal(call('getLimits', { projectId }).benchmarkActive, true);
  assert.throws(() => call('startPack', { packId: dev.id }), /性能基准/);
  const state = call('startPack', { packId: quiet.id });
  const report = call('progressPack', {
    actorId: d.id, packId: quiet.id, progress: 60, expectedUpdatedAt: state.updatedAt, nextPhase: 'report',
  });
  assert.equal(report.requiresStart, false);
  call('blockPack', { ...args, reason: '等待样本' });
  assert.equal(call('startPack', { packId: dev.id }).status, 'working');
  assert.throws(() => call('startPack', args), /性能基准/);
  assert.equal(call('heavyLog', { projectId: other.id }).items[0].checks.at(-1).gate, 'benchmark');
});

test('分阶段交接后不同进程争用同一个重活名额，重开数据库不丢进度', async (t) => {
  const { db, call, projectId, c, d, dept, pack, file } = diskFixture(t);
  const pending = [c,d].map((m) => {
    const w = pack(m.id, { actorId: dept.leadId, phases: ['analysis','build'] });
    const started = call('startPack', { packId: w.id });
    return call('progressPack', { packId: w.id, actorId: m.id, expectedUpdatedAt: started.updatedAt,
      nextPhase: 'build', progress: 44 });
  });
  db.close();
  await raceStarts(file, ...pending);
  const view = new Store(file,{ readOnly:true, capacity:fixed });
  try {
    const snap = view.call('snapshot', { projectId, includeLimits:true });
    assert.equal(snap.limits.activeHeavy, 1);
    assert.deepEqual(snap.packs.map((w)=>w.status).sort(), ['todo','working']);
    assert.ok(snap.packs.every((w) => w.phase === 'build' && w.progress === 44 && w.phases[0] === 'analysis'));
  } finally { view.close(); }
});

test('多个独立进程并发抢占最后一个执行名额，重启后保持全部记录', async (t) => {
  const { db, call, projectId, c, d, pack, file } = diskFixture(t);
  call('updateProject', { projectId, maxActive: 1 });
  const w1 = pack(c.id),
    w2 = pack(d.id);
  db.close();
  await raceStarts(file, w1, w2);
  const reopened = new Store(file);
  try {
    const state = reopened.call('snapshot', { projectId });
    assert.equal(state.members.filter((m) => m.status === 'working').length, 1);
    assert.equal(state.packs.filter((m) => m.status === 'working').length, 1);
    assert.equal(state.events.filter((e) => e.text.includes('开始执行')).length, 1);
  } finally {
    reopened.close();
  }
});

test('高负载拒绝保留当时的证据，复测不影响调度，后续启动不抹去拒绝', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { decide } = require('../core/capacity.cjs');
  let cpuPct = 91,
    evaluations = 0;
  const { call, projectId, c, d, pack, snapshot } = fixture(t, ':memory:', (input) => {
    evaluations++;
    return decide({
      ...input,
      threads: 12,
      totalGB: 32,
      freeGB: 20,
      cpuPct,
      cpuWindow: { rawCpuPct: 86, sampleMs: 149, at: Date.now() },
    });
  });
  const { id: packId } = pack(c.id, { workload: 'heavy', description: '不要记录任务正文' });
  const log = (params = {}) => call('heavyLog', { projectId, ...params });
  const before = snapshot();
  assert.throws(() => call('startPack', { packId, actorId: d.id }), /仅执行人/);
  assert.equal(log().total, 0);
  assert.throws(() => call('startPack', { packId }), { code: 'AO_HEAVY_LIMIT' });
  assert.deepEqual(snapshot(), before);
  const first = log().items[0];
  assert.equal(first.outcome, 'rejected');
  assert.equal(first.checks[0].gate, 'cpu');
  const limits = first.checks[0].limits;
  assert.equal(limits.cpuPct, 91);
  assert.equal(limits.cpuWindow.rawCpuPct, 86);
  assert.equal(limits.thresholds.cpuPct, 84);
  assert.equal(limits.gpu, null);
  assert.doesNotMatch(JSON.stringify(first), /不要记录|sessionId|session-a/);
  assert.equal(log({ memberId: d.id }).total, 0);
  assert.throws(() => log({ projectId: call('createProject', { name: '其他' }).id, packId }), /不属于/);
  t.mock.timers.tick(7000);
  assert.equal(log().items[0].samples.length, 6);
  assert.equal(evaluations, 1);
  cpuPct = 10;
  call('startPack', { packId });
  const later = log({ packId, memberId: c.id });
  assert.equal(later.total, 1);
  assert.equal(later.items[0].requestId, first.requestId);
  assert.ok(later.items[0].untilStartMs >= 0);
  assert.deepEqual(later.counts, { rejected: 1, started: 1 });
  assert.deepEqual(log({ onlyRejected: false, offset: 1, limit: 1 }).items, later.items);
});

test('每个项目的任务启动日志独立保留最近 2000 次，不向项目事件发送拒绝', (t) => {
  const { db, call, projectId, c, pack, snapshot } = fixture(t, ':memory:', () => ({ maxHeavy: 0 }));
  const packId = pack(c.id, { workload: 'heavy' }).id;
  const before = snapshot().events;
  const other = call('createProject', { name: '另一项目' }).id;
  db.db.prepare(`
    WITH RECURSIVE n(x) AS (VALUES(0) UNION ALL SELECT x+1 FROM n WHERE x<2000)
    INSERT INTO heavyStarts(requestId,projectId,packId,memberId,outcome,checkedAt,details)
    SELECT 'old-' || x,CASE WHEN x=0 THEN ? ELSE ? END,?,?,'rejected','2026-01-01','{}' FROM n
  `).run(other, projectId, packId, c.id);
  assert.throws(() => call('startPack', { packId }), { code: 'AO_HEAVY_LIMIT' });
  assert.equal(call('heavyLog', { projectId }).total, 2000);
  assert.equal(call('heavyLog', { projectId, offset: 1999 }).items[0].requestId, 'old-2');
  assert.equal(call('heavyLog', { projectId: other }).total, 1);
  assert.deepEqual(snapshot().events, before);
});

test('项目并发和硬件名额分别计数，普通任务不写入高负载日志', (t) => {
  const { call, projectId, c, d, pack } = fixture(t);
  call('updateProject', { projectId, maxActive: 1 });
  const ordinary = pack(c.id);
  const heavy = pack(d.id, { workload: 'heavy' });
  call('startPack', { packId: ordinary.id });
  assert.throws(() => call('startPack', { packId: heavy.id }), { code: 'AO_PROJECT_LIMIT' });
  const log = call('heavyLog', { projectId, onlyRejected: false });
  assert.equal(log.total, 1);
  assert.equal(log.items[0].checks[0].gate, 'project_limit');
  assert.equal(log.items[0].checks[0].projectActive, 1);
  assert.equal(log.items[0].checks[0].limits, null);
});

test('跨项目、跨进程的重活限额原子生效，普通任务不受影响，阻塞或提交释放名额', async (t) => {
  const { call, c, d, pack, projectId, file } = diskFixture(t);
  assert.deepEqual(call('getLimits'), { maxHeavy: 1, activeHeavy: 0 });
  const p2 = call('createProject', { name: '平行项目' });
  const w1 = pack(c.id, { workload: 'heavy' });
  const dep = call('createDepartment', { projectId: p2.id, name: '输出组' });
  const exporter = call('createMember', { departmentId: dep.id, name: '导出专员', role: '制作' });
  const w2 = call('createPack', {
    projectId: p2.id,
    assigneeId: exporter.id,
    title: '批量导出',
    workload: 'heavy',
  });
  const light = pack(d.id);
  assert.equal(light.workload, 'normal');
  await raceStarts(file, w1, w2);
  const states = [w1, w2].map((w) => call('getPack', { packId: w.id }));
  const winner = states.find((w) => w.status === 'working'),
    other = states.find((w) => w.status === 'todo');
  assert.equal(winner.status, 'working');
  assert.equal(other.status, 'todo');
  assert.deepEqual(call('getLimits'), { maxHeavy: 1, activeHeavy: 1 });
  assert.throws(() => call('startPack', { packId: other.id }), { code: 'AO_HEAVY_LIMIT', message: /高负载任务/ });
  assert.throws(() => call('updatePack', { packId: winner.id, workload: 'normal' }), /不可编辑/);
  assert.equal(call('startPack', { packId: light.id }).status, 'working');
  assert.equal(call('getLimits').activeHeavy, 1);
  assert.throws(() => call('setLimits', { maxHeavy: -1 }), /0 至 16/);
  assert.throws(() => call('setLimits', { maxHeavy: 17 }), /0 至 16/);
  assert.throws(() => call('setLimits', { maxHeavy: 1.5 }), /0 至 16/);
  assert.throws(() => call('setLimits', { actorId: c.id, maxHeavy: 2 }), /本机用户/);
  assert.deepEqual(call('setLimits', { maxHeavy: 2 }), { maxHeavy: 2, activeHeavy: 1 });
  call('startPack', { packId: other.id });
  assert.throws(() => call('setLimits', { maxHeavy: 1 }), /低于当前/);
  assert.deepEqual(call('getLimits'), { maxHeavy: 2, activeHeavy: 2 });
  call('blockPack', { packId: other.id, reason: '等待素材' });
  assert.equal(call('getLimits').activeHeavy, 1);
  call('submitPack', { packId: winner.id, output: '已导出' });
  assert.equal(call('getLimits').activeHeavy, 0);
  assert.equal(call('snapshot', { projectId }).packs[0].workload, 'heavy');
});

test('旧库保留已有任务，默认普通负载，升级后可改重活，重开保持设置', (t) => {
  const { db, pack, projectId, file } = diskFixture(t);
  const item = pack();
  db.db.exec(
    'DROP INDEX heavy_work; ALTER TABLE packs DROP COLUMN workload; ALTER TABLE packs DROP COLUMN reworkFeedback; DROP TABLE officeLimits;',
  );
  db.close();
  const migrated = new Store(file, { capacity: fixed });
  try {
    assert.deepEqual(migrated.call('snapshot', { projectId }).packs[0], item);
    assert.deepEqual(migrated.call('getLimits'), { maxHeavy: 1, activeHeavy: 0 });
    migrated.call('setLimits', { maxHeavy: 4 });
    migrated.call('updatePack', { packId: item.id, workload: 'heavy' });
  } finally {
    migrated.close();
  }
  const reopened = new Store(file, { capacity: fixed });
  try {
    assert.deepEqual(reopened.call('getLimits'), { maxHeavy: 4, activeHeavy: 0 });
    assert.equal(reopened.call('getPack', { packId: item.id }).workload, 'heavy');
  } finally {
    reopened.close();
  }
});

test('过期的队列授权不能启动修改后的任务', (t) => {
  const { call, pack, c } = fixture(t);
  assert.throws(() => pack(c.id, { workload: 'unknown' }), /预计资源占用/);
  const before = pack();
  const packId = before.id;
  const changed = call('updatePack', { packId, workload: 'heavy' });
  assert.ok(changed.updatedAt > before.updatedAt);
  assert.throws(() => call('startPack', { packId, expectedUpdatedAt: before.updatedAt }), /任务内容已变更/);
  assert.throws(() => call('startPack', { packId, expectedStatus: 'blocked' }), /任务状态已变更/);
  assert.deepEqual(call('getLimits'), { maxHeavy: 1, activeHeavy: 0 });
  assert.equal(
    call('startPack', { packId, expectedUpdatedAt: changed.updatedAt, expectedStatus: 'todo' }).status,
    'working',
  );
});

test('动态名额为零时暂停重活，记录最近启动时间，自动降低名额不影响在途工作', (t) => {
  let available = 0,
    inputs;
  const strategy = (raw) => {
    inputs = raw;
    return {
      maxHeavy: Math.min(available, raw.maxHeavy || 16),
      mode: raw.maxHeavy ? 'manual' : 'auto',
      reason: '等待资源恢复',
    };
  };
  const { call, pack, c, d } = fixture(t, ':memory:', strategy);
  const one = pack(c.id, { workload: 'heavy' }),
    two = pack(d.id, { workload: 'heavy' });
  assert.equal(call('getLimits').mode, 'auto');
  assert.deepEqual(inputs, { maxHeavy: 0, activeHeavy: 0, lastHeavyAt: 0 });
  assert.throws(() => call('startPack', { packId: one.id }), /等待资源恢复/);
  assert.equal(inputs.lastHeavyAt, 0);
  available = 4;
  assert.equal(call('setLimits', { maxHeavy: 1 }).maxHeavy, 1);
  const earliest = Date.now();
  call('startPack', { packId: one.id });
  assert.throws(() => call('startPack', { packId: two.id }), { code: 'AO_HEAVY_LIMIT', message: /高负载任务/ });
  assert.ok(inputs.lastHeavyAt >= earliest && inputs.lastHeavyAt <= Date.now());
  assert.equal(call('setLimits', { maxHeavy: 0 }).maxHeavy, 4);
  call('startPack', { packId: two.id });
  available = 0;
  const state = call('getLimits');
  assert.equal(state.activeHeavy, 2);
  assert.equal(state.maxHeavy, 0);
  assert.equal(state.mode, 'auto');
  assert.equal(call('getPack', { packId: one.id }).status, 'working');
});

test('旧版固定限额可升级为自动模式，且保留显式配置的较大并发上限', (t) => {
  const { db, file } = diskFixture(t);
  db.db.exec(
    'DROP TABLE officeLimits; CREATE TABLE officeLimits(id INTEGER PRIMARY KEY,maxHeavy INTEGER NOT NULL CHECK(maxHeavy BETWEEN 1 AND 16)); INSERT INTO officeLimits VALUES (1,3);',
  );
  db.close();
  const migrated = new Store(file, { capacity: (args) => ({ ...args, maxHeavy: args.maxHeavy || 8 }) });
  try {
    assert.equal(migrated.call('getLimits').maxHeavy, 3);
    assert.equal(migrated.call('setLimits', { maxHeavy: 0 }).maxHeavy, 8);
    assert.equal(migrated.call('getLimits').lastHeavyAt, 0);
  } finally {
    migrated.close();
  }
});
