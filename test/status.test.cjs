'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../core/store.cjs');
const { invoke } = require('../bridge/tools.cjs');

function team(t) {
  const db = new Store(':memory:', {
    capacity: ({ activeHeavy }) => ({
      activeHeavy,
      maxHeavy: 1,
      ceiling: 1,
      mode: 'manual',
      reason: activeHeavy ? '高负载任务已达上限' : '',
    }),
  });
  t.after(() => db.close());
  const write = (name, args) => db.call(name, args);
  const p = write('createProject', { name: '协作', maxActive: 3 });
  const projectId = p.id;
  const a = write('createDepartment', { projectId, name: '美术' });
  const b = write('createDepartment', { projectId, name: '研发' });
  const join = (departmentId, name) =>
    write('createMember', { departmentId, name, role: '设计师', sessionId: 'session-' + name });
  const m = join(a.id, '甲');
  const n = join(a.id, '乙');
  const x = join(b.id, '外部');
  const assign = (to, title, props) => write('createPack', { projectId, assigneeId: to.id, title, ...props });
  const status = (memberId, args) =>
    invoke(db, 'status', { projectId, ...(memberId ? { memberId } : {}), ...args });
  const diff = (cursor, memberId, args) =>
    invoke(db, 'changes', { projectId, cursor, ...(memberId ? { memberId } : {}), ...args });
  const start = (w) => write('startPack', { packId: w.id });
  const submit = (w) => write('submitPack', { packId: w.id, output: '交付细节'.repeat(200) });
  return { db, write, p, projectId, a, b, m, n, x, join, assign, status, diff, start, submit };
}

test('侧栏标题突出姓名，跨页区分同名成员，派工、调度不改变标题或绑定', (t) => {
  const { db, p, projectId, b, m, write, status, assign } = team(t);
  const second = write('createMember', { departmentId: b.id, name: '甲', role: '设计师' });
  const view = (args = {}) => invoke(db, 'snapshot', { projectId, view: 'team', ...args }).members.items;
  const all = view();
  assert.equal(all[0].suggestedThreadTitle, '项目负责人 · 总负责人｜协作');
  assert.equal(all.find((r) => r.id === m.id).suggestedThreadTitle, '甲 · 设计师｜协作');
  const duplicate = all.find((r) => r.id === second.id);
  assert.equal(duplicate.suggestedThreadTitle, '甲 #2 · 设计师｜协作');
  assert.deepEqual(view({ offset: all.length - 1, limit: 1 }), [duplicate]);
  assert.deepEqual(view({ memberId: second.id }), [duplicate]);
  assign(m, '本周临时任务');
  assert.deepEqual(view(), all);
  assert.equal(view({ memberId: m.id })[0].sessionId, m.sessionId);
  assert.ok(!JSON.stringify(status(p.leadId)).includes('suggestedThreadTitle'));
  write('updateProject', { projectId, name: '星河' });
  write('updateMember', { memberId: second.id, role: '界面\n设计师' });
  assert.equal(view({ memberId: second.id })[0].suggestedThreadTitle, '甲 #2 · 界面 设计师｜星河');
});

test('部门人数独立于开工上限，调度按人去重、优先已绑定成员并错开重活', (t) => {
  const { p, a, b, m, n, x, write, assign, status, projectId } = team(t);
  const empty = write('createDepartment', { projectId, name: '测试部' });
  assert.throws(() => assign({ id: empty.leadId }, '主管亲自测试'), /一线成员/);
  const tester = write('createMember', { departmentId: empty.id, name: '测试员', role: '测试' });
  assign(tester, '测试');
  write('updateMember', { memberId: m.id, status: 'sleeping' });
  const one = assign(m, '动作一', { workload: 'heavy' });
  assign(m, '动作二');
  const two = assign(n, '特效', { workload: 'heavy' });
  const three = assign(x, '普通工作');
  const state = status(p.leadId);
  assert.equal(state.capacity.max, 3);
  assert.equal(state.members.total, 8);
  assert.match(state.delegation.rule, /仅一线成员/);
  assert.equal(state.delegation.needsDelegation, undefined);
  assert.equal(status(m.id).delegation, undefined);
  const free = state.roles.items.flatMap((r) => r.freeIds);
  assert.ok(free.every((id) => ![p.leadId, a.leadId, b.leadId, empty.leadId].includes(id)));
  assert.equal(state.ready.total, 5);
  assert.deepEqual(
    state.departments.items.map((d) => [d.workers, d.unbound, d.leadOpen]),
    [
      [2, 1, 0],
      [1, 1, 0],
      [1, 2, 0],
    ],
  );
  assert.equal(state.members.items.find((i) => i.id === m.id).kind, 'worker');
  assert.equal(state.dispatch.length, 3);
  assert.deepEqual(
    state.dispatch.slice(0, 2).map((i) => i.packId),
    [one.id, three.id],
  );
  assert.equal(state.dispatch[0].memberStatus, 'sleeping');
  assert.equal(state.dispatch[0].hasSession, true);
  assert.equal(state.dispatch[2].hasSession, false);
  assert.ok(!state.dispatch.some((i) => i.packId === two.id));
  assert.deepEqual(
    status(a.leadId).departments.items.map((d) => d.id),
    [a.id],
  );
  assert.equal(status(m.id).departments, undefined);
  assert.doesNotMatch(JSON.stringify(status(a.leadId)), /session-|普通工作|测试部/);
  assert.equal(status(p.leadId, { limit: 1 }).dispatch.length, 1);
  write('updateProject', { projectId, maxActive: 1 });
  assert.equal(status().dispatch.length, 1);
  write('startPack', { packId: one.id });
  assert.deepEqual(status().dispatch, []);
  assert.equal(status(b.leadId).ready.total, 0);
});

test('两级验收均退回原执行人，排队优先返工，受阻后保留修改要求', (t) => {
  const { p, a, m, n, write, assign, status, diff, start, submit } = team(t);
  for (const [reviewer, owner] of [
    [a.leadId, m.id],
    [p.leadId, n.id],
  ]) {
    const regular = assign({ id: owner }, '其他计划');
    const job = assign({ id: owner }, '检查交付', { reviewerId: reviewer });
    const packId = job.id;
    start(job);
    submit(job);
    assert.match(status(reviewer).review.onFailure, /不代修/);
    const before = status(owner);
    start(regular);
    const returned = write('reviewPack', { packId, actorId: reviewer, accept: false, feedback: '补齐验收数据' });
    assert.equal(returned.assigneeId, owner);
    assert.equal(returned.reviewerId, reviewer);
    assert.ok(
      diff(before.cursor, owner).events.some((e) => e.packId === packId && e.text.includes('补齐验收数据')),
    );
    assert.ok(!status(reviewer).dispatch.some((d) => d.packId === packId));
    submit(regular);
    assign({ id: owner }, '下一项任务');
    const batch = status(reviewer).dispatch.find((d) => d.memberId === owner);
    assert.equal(batch.packId, packId);
    assert.equal(batch.reason, 'rework');
    assert.throws(() => write('updatePack', { packId, actorId: reviewer, assigneeId: reviewer }), /原执行人/);
    assert.throws(() => write('updatePack', { packId, assigneeId: reviewer }), /原执行人/);
    assert.throws(() => write('startPack', { packId, actorId: reviewer }), /仅执行人/);
    start(job);
    const blocked = write('blockPack', { packId, actorId: owner, reason: '缺少测试环境' });
    assert.equal(blocked.reworkFeedback, '补齐验收数据');
    assert.equal(blocked.feedback, '缺少测试环境');
    assert.throws(
      () => write('updatePack', { packId, actorId: p.leadId, assigneeId: owner === n.id ? m.id : n.id }),
      /原执行人/,
    );
    assert.equal(write('startPack', { packId, actorId: owner }).feedback, '补齐验收数据');
    submit(job);
    const done = write('reviewPack', { packId, actorId: reviewer, accept: true, expectedRevision: 2 });
    assert.equal(done.status, 'done');
    assert.equal(done.assigneeId, owner);
    assert.equal(done.reworkFeedback, '');
  }
});

test('管理者不能认领任务、伪装岗位或绕过开工，旧任务仅在安全停手后移交', (t) => {
  const { db, p, a, b, m, x, write, assign, status } = team(t);
  for (const actorId of [p.leadId, a.leadId]) {
    const packId = assign(m, '跨部门集成', { workload: 'heavy' }).id;
    const args = { actorId, packId };
    write('updateMember', { memberId: actorId, actorId, role: '工程师' });
    assert.throws(() => write('updateMember', { memberId: actorId, actorId, status: 'working' }), /一线成员/);
    assert.throws(() => write('updatePack', { ...args, assigneeId: actorId }), /一线成员/);
    // Reproduce a pre-upgrade record without enabling a production bypass.
    db.db.prepare('UPDATE packs SET assigneeId=? WHERE id=?').run(actorId, packId);
    const before = status(actorId);
    assert.ok(before.delegation.needsDelegation.items.some((row) => row.id === packId));
    assert.ok(!before.ready.items.some((row) => row.id === packId));
    assert.ok(!before.dispatch.some((row) => row.memberId === actorId));
    assert.throws(() => write('startPack', args), /移交/);
    assert.throws(() => write('startPack', { packId }), /移交/);
    db.db.prepare("UPDATE packs SET status='working',progress=82 WHERE id=?").run(packId);
    db.db.prepare("UPDATE members SET status='working' WHERE id=?").run(actorId);
    assert.equal(status(actorId).capacity.heavy.active, 1);
    assert.throws(() => write('progressPack', { ...args, progress: 90 }), /blockPack/);
    assert.throws(() => write('submitPack', { ...args, output: '代修' }), /blockPack/);
    assert.throws(() => write('updatePack', { ...args, assigneeId: m.id }), /不可编辑/);
    write('blockPack', { ...args, reason: '已停手，保留成果' });
    assert.equal(status(actorId).capacity.heavy.active, 0);
    assert.throws(() => write('updatePack', { packId, actorId: b.leadId, assigneeId: x.id }), /仅负责人/);
    if (actorId === a.leadId) assert.throws(() => write('updatePack', { ...args, assigneeId: x.id }), /本部门/);
    const moved = write('updatePack', { ...args, assigneeId: m.id });
    assert.equal(moved.id, packId);
    assert.equal(moved.status, 'todo');
    assert.equal(moved.progress, 82);
    assert.equal(moved.reviewerId, a.leadId);
    assert.equal(status(actorId).delegation.needsDelegation, undefined);
    assert.equal(write('startPack', { packId, actorId: m.id }).status, 'working');
    write('submitPack', { packId, actorId: m.id, output: '一线成果' });
    write('reviewPack', { packId, actorId: a.leadId, accept: true });
  }
});

test('旧版主管交付被退回后只允许下派一线，保留历史版本，之后锁定返工人', (t) => {
  const { db, p, a, m, n, assign, status, write, start, submit } = team(t);
  const item = assign(m, '旧主管交付');
  const packId = item.id;
  db.db
    .prepare("UPDATE packs SET status='review',assigneeId=?,reviewerId=?,output='初稿',revision=1 WHERE id=?")
    .run(a.leadId, p.leadId, packId);
  const redo = write('reviewPack', { packId, actorId: p.leadId, accept: false, feedback: '补齐复验依据' });
  assert.equal(redo.handoff.needsDelegation, true);
  assert.equal(redo.handoff.memberId, null);
  assert.equal(status(a.leadId).dispatch.length, 0);
  const moved = write('updatePack', { packId, actorId: a.leadId, assigneeId: m.id, reviewerId: p.leadId });
  assert.equal(moved.feedback, '补齐复验依据');
  assert.equal(moved.output, '初稿');
  assert.equal(moved.revision, 1);
  assert.equal(status(a.leadId).dispatch[0].reason, 'rework');
  assert.throws(() => write('updatePack', { packId, actorId: p.leadId, assigneeId: n.id }), /原执行人/);
  start(item);
  assert.equal(submit(item).revision, 2);
  assert.equal(
    write('reviewPack', { packId, actorId: p.leadId, accept: true, expectedRevision: 2 }).status,
    'done',
  );
});

test('负载恢复无需写项目事件，下次 changes 提示调度一次，避免重复通知', (t) => {
  const { db, a, b, m, n, assign, status, diff } = team(t);
  let held = true;
  db.capacity = () => (held ? { maxHeavy: 0, cooldownMs: 2000, reason: '观察期' } : { maxHeavy: 2 });
  assign(n, '普通任务');
  assign(m, '渲染', { workload: 'heavy' });
  const before = status(a.leadId);
  const other = status(b.leadId);
  assert.equal(before.capacity.heavy.cooldownMs, 2000);
  assert.equal(before.held.total, 1);
  assert.equal(diff(before.cursor, a.leadId).refresh, undefined);
  held = false;
  const recovered = diff(before.cursor, a.leadId);
  assert.deepEqual(recovered.events, []);
  assert.match(recovered.refresh, /dispatch/);
  assert.equal(diff(recovered.cursor, a.leadId).refresh, undefined);
  assert.equal(diff(other.cursor, b.leadId).refresh, undefined);
  assert.equal(status(a.leadId).dispatch.length, 2);
});

test('决策快照按组织层级计算，分离直属汇报、并发、阻塞、验收与可开工包', (t) => {
  const { write, p, a, b, m, n, x, assign, status, start, submit } = team(t);
  const upstream = assign(x, '外部项目内部名称', { workload: 'heavy' });
  const asset = assign(m, '角色', { dependsOn: [upstream.id] });
  const render = assign(m, '渲染', { workload: 'heavy' });
  const other = assign(n, '后续待办');
  const current = assign(n, '动作自检');
  const stopped = assign(m, '待素材');
  start(stopped);
  write('blockPack', { packId: stopped.id, reason: '待确认色板' });
  start(upstream);
  start(current);
  write('progressPack', { packId: current.id, progress: 44 });
  write('report', { fromId: m.id, text: '紧急', level: 'urgent' });
  write('report', { fromId: n.id, text: '普通' });
  write('report', { fromId: a.leadId, text: '部门汇总' });
  const global = status(p.leadId);
  assert.equal(global.progress.total, 6);
  assert.equal(global.scope.type, 'project');
  assert.deepEqual(
    global.reports.items.map((r) => r.text),
    ['部门汇总'],
  );
  const dept = status(a.leadId);
  assert.equal(dept.progress.total, 5);
  assert.equal(dept.reports.items[0].level, 'urgent');
  assert.equal(dept.working.items[0].progress, 44);
  assert.equal(dept.working.total, 1);
  assert.equal(dept.unmet.items[0].id, asset.id);
  assert.equal(dept.unmet.items[0].needs.items[0].id, upstream.id);
  assert.equal(dept.blocked.items[0].feedback, '待确认色板');
  assert.equal(dept.capacity.active, 2);
  assert.equal(dept.capacity.heavy.available, 0);
  assert.equal(dept.held.items.find((w) => w.id === render.id).reason, '高负载任务已达上限');
  assert.match(dept.held.items.find((w) => w.id === other.id).reason, /成员/);
  assert.equal(dept.ready.total, 0);
  assert.equal(dept.roles.items.find((r) => r.role === '设计师').open, 5);
  assert.equal(status(undefined, { departmentId: a.id }).progress.total, 5);
  assert.equal(status(p.leadId, { departmentId: b.id }).progress.total, 1);
  const single = status(m.id);
  assert.equal(single.progress.total, 3);
  assert.equal(single.scope.type, 'personal');
  assert.equal(single.members.total, 1);
  assert.doesNotMatch(JSON.stringify(single), /session-|外部项目内部名称|后续待办|部门汇总/);
  assert.throws(() => status('invalid'), /成员/);
  assert.throws(() => status(m.id, { departmentId: b.id }), /部门/);
  assert.throws(() => status(a.leadId, { departmentId: b.id }), /部门/);
  submit(current);
  assert.equal(status(a.leadId).review.items[0].forScope, true);
  assert.equal(status(n.id).review.items[0].forScope, false);
  assert.equal(status(n.id).ready.items[0].id, other.id);
  submit(upstream);
  write('reviewPack', { packId: upstream.id, accept: true });
  assert.equal(status(m.id).ready.total, 2);
  assert.equal(status(m.id).unmet.total, 0);
  assert.equal(status().progress.accepted, 1);
});

test('事件以入库顺序翻页，同毫秒、延迟写入及分页中新增均不漏不重', (t) => {
  const { db, p, a, b, join, diff, status, write, projectId } = team(t);
  const before = status(a.leadId);
  join(a.id, '新增甲');
  join(b.id, '其他部门');
  join(a.id, '新增乙');
  write('updateDepartment', { actorId: p.leadId, departmentId: a.id, name: '新美术' });
  // Equal creation times and a delayed event with an old timestamp are legal.
  db.db.prepare('UPDATE events SET createdAt=? WHERE projectId=?').run('2022-01-01T00:00:00.000Z', projectId);
  const first = diff(before.cursor, a.leadId, { limit: 1 });
  assert.equal(first.hasMore, true);
  assert.ok(first.refresh);
  assert.match(first.events[0].text, /新增甲/);
  join(a.id, '新增丙');
  db.db
    .prepare('UPDATE events SET createdAt=? WHERE rowid=(SELECT max(rowid) FROM events)')
    .run('2020-01-01T00:00:00.000Z');
  const second = diff(first.cursor, a.leadId, { limit: 2 });
  const third = diff(second.cursor, a.leadId, { limit: 2 });
  const texts = [...first.events, ...second.events, ...third.events].map((e) => e.text);
  assert.equal(texts.length, 4);
  ['新增甲', '新增乙', '新美术', '新增丙'].forEach((s, i) => assert.ok(texts[i].includes(s)));
  assert.equal(third.hasMore, undefined);
  assert.deepEqual(diff(third.cursor, a.leadId), { cursor: third.cursor, events: [] });
  assert.throws(() => diff(third.cursor, b.leadId), /status/);
  assert.throws(() => diff('bad', a.leadId), /status/);
  assert.throws(() => diff(first.cursor, a.leadId, { limit: 0 }), /limit/);
});

test('已读事件批量记录，跨部门前置工作包仅提示变动，转岗触发范围更新', (t) => {
  const { m, n, a, b, x, write, projectId, status, diff, assign, start, submit } = team(t);
  const report = write('report', { fromId: m.id, text: '交接' });
  const before = status(a.leadId);
  write('readReports', { projectId, ids: [report.id], actorId: a.leadId });
  const read = diff(before.cursor, a.leadId);
  assert.equal(read.events.length, 1);
  assert.match(read.events[0].text, /已读/);
  write('readReports', { projectId, ids: [report.id], actorId: a.leadId });
  assert.equal(diff(read.cursor, a.leadId).events.length, 0);
  const p = assign(x, '仅研发可读');
  assign(m, '仅本人负责', { dependsOn: [p.id] });
  const mine = status(m.id);
  const peer = status(n.id);
  start(p);
  submit(p);
  const changed = diff(mine.cursor, m.id);
  assert.equal(changed.events.length, 2);
  assert.doesNotMatch(JSON.stringify(changed), /仅研发可读|交付细节/);
  assert.equal(diff(peer.cursor, n.id).events.length, 0);
  const dept = status(a.leadId);
  write('updateMember', { memberId: m.id, departmentId: b.id });
  assert.ok(diff(dept.cursor, a.leadId).refresh);
  assert.throws(() => diff(mine.cursor, m.id), /status/);
});
