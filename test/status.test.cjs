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

test('首次派工须明确两项范围，旧客户端可用分行标签，旧任务不被改写', (t) => {
  const { db, projectId, a, m, n, assign, status } = team(t);
  const base = { projectId, actorId: a.leadId, assigneeId: m.id, title: '桥梁光照' };
  const scope = { writeScope: '桥梁源码和既有测试', readOnlyScope: '正式页与预览' };
  const create = (args) => invoke(db, 'createPack', { ...base, ...args });
  assert.throws(() => create({}), /writeScope.*readOnlyScope/);
  assert.throws(() => create({ writeScope: '源码' }), /readOnlyScope/);
  assert.throws(() => create({ ...scope, readOnlyScope: '  ' }), /readOnlyScope/);
  assert.throws(() => create({ ...scope, readOnlyScope: scope.writeScope }), /不能相同/);
  assert.throws(() => create({ ...scope, description: '可修改范围：无' }), /矛盾/);
  assert.throws(() => create({ ...scope, actorId: m.id }), /负责人/);
  assert.equal(status(m.id).ready.total, 0);
  const w = create({ description: '修正明暗跳变。\r\n可修改范围：桥梁源码和既有测试\r\n只读范围: 正式页与预览' });
  assert.equal(w.description, '修正明暗跳变。');
  const [job] = status(m.id).dispatch;
  assert.equal(job.writeScope, scope.writeScope);
  assert.equal(job.readOnlyScope, scope.readOnlyScope);
  assert.equal(job.updatedAt, w.updatedAt);
  assert.equal(status(m.id).supervisorId, a.leadId);
  const old = assign(n, '旧任务');
  assert.equal(status(n.id).dispatch[0].needsScopeCheck, true);
  assert.match(invoke(db, 'startPack', { packId: old.id, actorId: n.id }).scopeHint, /核对原授权/);
});

test('执行前范围不清只投递直属主管一次，已读不解锁，旧客户端可在原任务答复', (t) => {
  const { db, projectId, p, a, b, m, n, status } = team(t);
  const w = invoke(db, 'createPack', { projectId, actorId: a.leadId, assigneeId: m.id,
    title: '桥梁光照', description: '修正闪烁', writeScope: '桥梁源码', readOnlyScope: '预览' });
  const job = { packId: w.id, actorId: m.id };
  const ask = (args) => invoke(db, 'blockPack', { ...job, reason: '范围待确认 · 能否修改对应测试？', ...args });
  assert.throws(() => ask({ actorId: n.id }), /仅执行人/);
  const paused = ask();
  assert.equal(paused.toId, a.leadId);
  assert.equal(paused.status, 'blocked');
  assert.equal(ask().scopeRequestId, paused.scopeRequestId);
  assert.equal(status(a.leadId).reports.total, 1);
  assert.match(invoke(db, 'inbox', { memberId: a.leadId }).items[0].text, /能否修改对应测试/);
  for (const who of [p.leadId, b.leadId, undefined]) assert.equal(status(who).reports.total, 0);
  assert.equal(status(a.leadId).blocked.items[0].scopeRequestId, paused.scopeRequestId);
  assert.equal(status(m.id).capacity.active, 0);
  assert.equal(status(m.id).dispatch.length, 0);
  invoke(db, 'readReports', { projectId, actorId: a.leadId, ids: [paused.scopeRequestId] });
  const edit = (args) => invoke(db, 'updatePack', { packId: w.id, actorId: a.leadId, ...args });
  const reply = { description: '可修改范围：源码与测试\n只读范围：预览' };
  for (const actorId of [m.id, b.leadId]) assert.throws(() => edit({ ...reply, actorId }), /负责人/);
  assert.throws(() => edit({ assigneeId: n.id }), /执行人/);
  assert.throws(() => edit({ writeScope: '源码' }), /readOnlyScope/);
  assert.throws(() => edit({ ...reply, expectedUpdatedAt: w.updatedAt }), /已变更/);
  assert.equal(edit({ title: '桥梁光照修复' }).status, 'blocked');
  assert.throws(() => invoke(db, 'startPack', job), /等待主管/);
  const resolved = edit(reply);
  assert.equal(resolved.description, w.description);
  assert.equal(resolved.status, 'todo');
  assert.equal(status(m.id).dispatch[0].writeScope, '源码与测试');
  const start = invoke(db, 'startPack', { ...job, expectedUpdatedAt: resolved.updatedAt });
  assert.equal(start.supervisorId, a.leadId);
  assert.equal(start.readOnlyScope, '预览');
});

test('返工中澄清范围释放名额，答复保留原阶段、进度、版本和返工意见', (t) => {
  const { db, projectId, a, m, status, start, submit } = team(t);
  const w = invoke(db, 'createPack', { projectId, actorId: a.leadId, assigneeId: m.id, title: '输出效果图',
    writeScope: '输出目录', readOnlyScope: '参考图', phases: ['build'] });
  start(w);
  submit(w);
  const lead = { packId: w.id, actorId: a.leadId };
  const job = { packId: w.id, actorId: m.id };
  invoke(db, 'reviewPack', { ...lead, accept: false, feedback: '修正亮度' });
  start(w);
  const progress = invoke(db, 'progressPack', { ...job, progress: 37, note: '已复现' });
  assert.equal(status(m.id).capacity.heavy.active, 1);
  const paused = invoke(db, 'blockPack', { ...job, needsClarification: true,
    expectedUpdatedAt: progress.updatedAt, reason: '能否更新对照图？' });
  assert.equal(paused.reworkFeedback, '修正亮度');
  assert.equal(status(m.id).capacity.heavy.active, 0);
  assert.equal(status(m.id).capacity.active, 0);
  const resolved = invoke(db, 'updatePack', { ...lead, expectedUpdatedAt: paused.updatedAt,
    writeScope: '仅输出目录', readOnlyScope: '参考图和对照图' });
  assert.equal(status(a.leadId).reports.total, 0);
  assert.equal(resolved.status, 'rework');
  assert.equal(resolved.feedback, '修正亮度');
  assert.equal(resolved.progress, 37);
  assert.equal(resolved.revision, 1);
  assert.equal(resolved.phase, 'build');
  assert.equal(status(m.id).capacity.active, 0);
  assert.equal(invoke(db, 'startPack', job).feedback, '修正亮度');
});

test('推理强度核对按研发部门和角色限定，支持分页，保留明确的档位选择', (t) => {
  const { db, projectId, p, a, b, m, n, x, status } = team(t);
  const setDiscipline = (d, discipline) =>
    invoke(db, 'updateDepartment', { departmentId: d.id, actorId: p.leadId, discipline });
  setDiscipline(a, 'development');
  const change = (memberId, effort) => invoke(db, 'updateMember', { memberId, actorId: p.leadId, effort });
  assert.equal(status(p.leadId).delegation.checkEffort, undefined);
  assert.equal(change(a.leadId, 'high').effortHint, undefined);
  assert.match(change(m.id, 'high').effortHint, /xhigh/);
  change(n.id, 'medium');
  change(x.id, 'high');
  const view = status(p.leadId, { limit: 1 });
  assert.equal(view.delegation.checkEffort.total, 2);
  assert.equal(view.delegation.checkEffort.items.length, 1);
  assert.equal(status(m.id).delegation, undefined);
  assert.equal(status(m.id).members.items[0].effort, 'high');
  assert.equal(status(n.id).members.items[0].effort, 'medium');
  assert.deepEqual(status(a.leadId).delegation.checkEffort.items.map((row) => row.memberId), [m.id, n.id]);
  for (const type of ['quality', 'architecture', 'other', 'auto']) {
    setDiscipline(b, type);
    assert.equal(status(b.leadId).delegation.checkEffort, undefined);
    assert.equal(status(p.leadId).delegation.checkEffort.total, 2);
  }
  const added = invoke(db, 'createMember', {
    actorId: a.leadId, departmentId: a.id, name: '一线开发', role: '研发工程师', effort: 'high',
  });
  assert.match(added.effortHint, /xhigh/);
  assert.equal(status(p.leadId).delegation.checkEffort.total, 3);
  assert.equal(invoke(db, 'snapshot', { projectId, memberId: added.id }).member.effort, 'high');
});

test('推理强度随派工、验收和返工带给正确的成员，调整记录不改动执行中的任务', (t) => {
  const { db, p, b, a, m, x, assign, status, start, submit, diff } = team(t);
  invoke(db, 'updateDepartment', { departmentId: b.id, actorId: p.leadId, discipline: 'development' });
  const change = (memberId, effort, actorId) => invoke(db, 'updateMember', { memberId, actorId, effort });
  change(m.id, 'medium', a.leadId);
  const pack = assign(x, '应用开发', { reviewerId: m.id, workload: 'normal' });
  assert.equal(status(b.leadId).dispatch[0].thinking, 'xhigh');
  change(x.id, 'high', b.leadId);
  assert.equal(status(p.leadId).dispatch[0].thinking, 'high');
  start(pack);
  const before = status(b.leadId);
  assert.equal(before.delegation.checkEffort.total, 1);
  assert.equal(change(x.id, 'xhigh', b.leadId).sessionId, x.sessionId);
  const after = status(b.leadId);
  assert.equal(after.delegation.checkEffort, undefined);
  assert.deepEqual(after.working, before.working);
  assert.equal(after.capacity.active, before.capacity.active);
  assert.deepEqual(after.dispatch, []);
  assert.match(diff(before.cursor, b.leadId).events[0].text, /high → xhigh/);
  submit(pack);
  assert.equal(status(m.id).review.items[0].thinking, 'medium');
  assert.equal(status(b.leadId).review.items[0].thinking, undefined);
  const redo = invoke(db, 'reviewPack', {
    actorId: m.id, packId: pack.id, expectedRevision: 1, accept: false, feedback: '请补充恢复验证',
  });
  assert.equal(redo.handoff.thinking, 'xhigh');
  assert.equal(status(b.leadId).dispatch[0].thinking, 'xhigh');
});

test('主管按部门、总负责人按项目等待交付，本人活动优先，收尾后状态与团队快照一致', (t) => {
  const { db, p, a, b, m, n, x, projectId, assign, start, submit, write, status } = team(t);
  const ids = [p.leadId, a.leadId, b.leadId, m.id, n.id, x.id];
  function check(...expected) {
    const project = status(p.leadId);
    const team = invoke(db, 'snapshot', { projectId, view: 'team' }).members;
    for (const rows of [project.members.items, team.items, write('snapshot', { projectId, executionOnly: true }).members])
      assert.deepEqual(ids.map((id) => rows.find((r) => r.id === id).status), expected);
    assert.equal(status(a.leadId).members.items.find((r) => r.id === a.leadId).status, expected[1]);
  }
  check('idle', 'idle', 'idle', 'idle', 'idle', 'idle');
  const first = assign(m, '场景');
  const other = assign(x, '交互', { dependsOn: [first.id] });
  check('waiting', 'waiting', 'waiting', 'waiting', 'idle', 'waiting');
  start(first);
  const self = { memberId: a.leadId, actorId: a.leadId };
  const { activity } = write('updateMember', { ...self, activity: 'coordinate' });
  check('waiting', 'working', 'waiting', 'working', 'idle', 'waiting');
  assert.equal(status(p.leadId).capacity.active, 1);
  assert.equal(write('updateMember', { ...self, activity: 'finish', activityId: activity.id }).status, 'waiting');
  submit(first);
  write('reviewPack', { packId: first.id, actorId: a.leadId, accept: true });
  check('waiting', 'sleeping', 'waiting', 'sleeping', 'idle', 'waiting');
  assert.equal(status(x.id).dispatch[0].packId, other.id);
  assert.equal(status(p.leadId).capacity.active, 0);
  start(other);
  submit(other);
  write('reviewPack', { packId: other.id, actorId: b.leadId, accept: true });
  check('sleeping', 'sleeping', 'sleeping', 'sleeping', 'idle', 'sleeping');
  assert.deepEqual(new Set(status(a.leadId).roles.items.flatMap((r) => r.freeIds)), new Set([m.id, n.id]));
});

test('只有协调、汇报或已移交的执行记录也算工作，单纯建档和改资料不算', (t) => {
  const { db, a, m, n, x, write, status, assign, start, projectId } = team(t);
  const current = (memberId) => status(memberId).members.items.find((r) => r.id === memberId).status;
  const self = { memberId: a.leadId, actorId: a.leadId };
  const { activity } = write('updateMember', { ...self, activity: 'coordinate', note: '核对接口' });
  assert.equal(current(a.leadId), 'working');
  assert.equal(write('updateMember', { ...self, activity: 'finish', activityId: activity.id }).status, 'sleeping');
  assert.equal(current(a.leadId), 'sleeping');
  write('report', { fromId: x.id, text: '已核对交付清单' });
  assert.equal(current(x.id), 'sleeping');
  assert.equal(write('updateMember', { memberId: x.id, status: 'idle' }).status, 'sleeping');
  write('updateMember', { memberId: n.id, role: '开始协调', sessionId: 'new-session' });
  const job = assign(n, '开始验收「地图」');
  write('updatePack', { packId: job.id, assigneeId: m.id });
  assert.equal(current(n.id), 'idle');
  start(job);
  write('blockPack', { packId: job.id, reason: '缺少资源' });
  write('updatePack', { packId: job.id, assigneeId: n.id });
  assert.equal(current(m.id), 'sleeping');
  assert.equal(current(n.id), 'waiting');
  const projected = db.call('snapshot', { projectId, executionOnly: true });
  assert.deepEqual(projected.members, db.call('snapshot', { projectId }).members);
});

test('验收登记由本人发起，进展、暂停、退回和新版复验都同步到成员与调度', (t) => {
  const { db, write, projectId, p, b, m, x, status, diff, assign, start, submit } = team(t);
  const self = { memberId: m.id, actorId: m.id };
  const sync = (activity, args) => invoke(db, 'updateMember', { ...self, activity, ...args });
  write('updateMember', { ...self, status: 'sleeping' });
  const w = assign(x, '存档恢复', { reviewerId: m.id });
  const v1 = { packId: w.id, expectedRevision: 1 };
  start(w);
  submit(w);
  const pending = status(m.id);
  assert.equal(pending.members.items[0].status, 'waiting');
  assert.ok(!pending.roles.items[0].freeIds.includes(m.id));
  assert.equal(pending.capacity.active, 0);
  assert.match(pending.review.onStart, /updateMember/);
  assert.equal(pending.review.items[0].inProgress, undefined);
  const original = status(b.leadId);
  const result = sync('review', v1);
  assert.equal(result.status, 'working');
  assert.equal(result.registeredStatus, 'sleeping');
  assert.equal(result.activity.label, '验收中');
  const activityId = result.activity.id;
  assert.equal(sync('review', v1).activity.id, activityId);
  assert.match(diff(original.cursor, b.leadId).refresh, /status/);
  const busy = status(m.id);
  assert.equal(busy.review.items[0].inProgress, true);
  assert.equal(busy.roles.items[0].freeIds.length, 0);
  assert.equal(busy.activities.total, 1);
  assert.equal(busy.working.total, 0);
  assert.equal(status(p.leadId).capacity.active, 1);
  assert.equal(busy.capacity.heavy.active, 0);
  assert.equal(invoke(db, 'snapshot', { projectId, packId: w.id }).reviewing, true);
  const note = '已验证旧存档';
  sync('progress', { activityId, note });
  assert.equal(status(m.id).activities.items[0].note, note);
  const next = assign(m, '其他任务');
  assert.throws(() => start(next), /已登记/);
  assert.match(status(m.id).held.items[0].reason, /已登记/);
  assert.equal(status(p.leadId).dispatch.length, 0);
  assert.throws(() => sync('finish', { activityId }), /reviewPack/);
  assert.equal(sync('pause', { activityId }).status, 'waiting');
  assert.equal(status(m.id).dispatch[0].packId, next.id);
  assert.equal(sync('review', v1).activity.revision, 1);
  assert.throws(() => sync('pause', { activityId }), /已结束/);
  const decision = { ...v1, actorId: m.id, accept: false, feedback: '恢复后需要保留上次位置' };
  assert.throws(() => invoke(db, 'reviewPack', { ...decision, expectedRevision: 2 }), /expectedRevision|版本/);
  assert.equal(status(m.id).activities.total, 1);
  assert.equal(invoke(db, 'reviewPack', decision).status, 'rework');
  assert.equal(status(m.id).members.items[0].status, 'waiting');
  start(w);
  submit(w);
  assert.throws(() => sync('review', v1), /expectedRevision/);
  sync('review', { ...v1, expectedRevision: 2 });
  invoke(db, 'reviewPack', { ...v1, expectedRevision: 2, actorId: m.id, accept: true });
  assert.equal(status(m.id).activities.total, 0);
  assert.equal(status(p.leadId).capacity.active, 0);
});

test('工作同步校验身份与名额，允许主管在满员时协调，不覆盖原任务状态', (t) => {
  const { db, write, projectId, p, a, m, n, x, status, assign, start, submit } = team(t);
  const sync = (id, activity, args) => invoke(db, 'updateMember', { actorId: id, memberId: id, activity, ...args });
  write('updateProject', { projectId, maxActive: 1 });
  const w = assign(x, '跨组交付', { reviewerId: m.id });
  const v = { packId: w.id, expectedRevision: 1 };
  start(w);
  assert.throws(() => sync(x.id, 'report'), /正在执行/);
  submit(w);
  assert.throws(() => sync(n.id, 'review', v), /指定验收人/);
  assert.throws(() => sync(m.id, 'review', { ...v, actorId: p.leadId }), /本人/);
  assert.throws(() => sync(m.id, 'review', { ...v, status: 'working' }), /不能同时/);
  assert.throws(() => sync(m.id, 'coordinate'), /主管/);
  const other = assign(n, '另一任务');
  start(other);
  assert.throws(() => sync(m.id, 'review', v), /最多允许/);
  const manager = sync(a.leadId, 'coordinate', { note: '协调验收' });
  assert.equal(manager.activity.label, '协调中');
  assert.equal(status(p.leadId).capacity.active, 1);
  sync(a.leadId, 'finish', { activityId: manager.activity.id });
  submit(other);
  sync(m.id, 'review', v);
  assert.throws(() => sync(m.id, 'report'), /已有其他工作/);
  assert.throws(() => write('updateMember', { memberId: m.id, sessionId: 'other' }), /先完成或暂停/);
  assert.throws(() => write('updateProject', { projectId, archived: true }), /正在验收/);
  const queued = assign(n, '待启动');
  assert.throws(() => start(queued), /最多允许/);
  const managerReview = { packId: other.id, expectedRevision: 1 };
  sync(a.leadId, 'review', managerReview);
  assert.equal(status(p.leadId).capacity.active, 1);
  invoke(db, 'reviewPack', { ...managerReview, actorId: a.leadId, accept: true });
  assert.equal(status(p.leadId).activities.total, 1);
  assert.equal(status(m.id).members.items[0].status, 'working');
});

test('验收登记期间自己的交付获通过，结束后采用最新状态', (t) => {
  const { db, a, m, x, status, assign, start, submit } = team(t);
  const own = assign(m, '本人的交付');
  const other = assign(x, '他人的交付', { reviewerId: m.id });
  for (const w of [own, other]) {
    start(w);
    submit(w);
  }
  const review = { packId: other.id, actorId: m.id, expectedRevision: 1 };
  const member = invoke(db, 'updateMember', { ...review, memberId: m.id, activity: 'review' });
  assert.equal(member.registeredStatus, 'waiting');
  invoke(db, 'reviewPack', { packId: own.id, actorId: a.leadId, expectedRevision: 1, accept: true });
  const current = status(m.id).members.items[0];
  assert.equal(current.status, 'working');
  assert.equal(current.registeredStatus, 'sleeping');
  invoke(db, 'reviewPack', { ...review, accept: true });
  assert.equal(status(m.id).members.items[0].status, 'sleeping');
});

test('工作同步超时后无心跳释放名额，增量可感知，原任务仍待验收', (t) => {
  const { db, p, m, x, status, diff, assign, start, submit } = team(t);
  const w = assign(x, '交付版本', { reviewerId: m.id });
  start(w);
  submit(w);
  const self = { actorId: m.id, memberId: m.id };
  const { activity } = invoke(db, 'updateMember', { ...self, activity: 'review', packId: w.id, expectedRevision: 1 });
  assert.equal(Date.parse(activity.expiresAt) - Date.parse(activity.updatedAt), 3600000);
  const before = status(p.leadId);
  db.db.prepare('UPDATE memberActivities SET expiresAt=? WHERE id=?').run('2000-01-01T00:00:00.000Z', activity.id);
  assert.match(diff(before.cursor, p.leadId).refresh, /status/);
  assert.equal(status(m.id).capacity.active, 0);
  assert.equal(status(m.id).review.total, 1);
  assert.equal(status(m.id).review.items[0].inProgress, undefined);
  assert.throws(() => invoke(db, 'updateMember', { ...self, activity: 'progress', activityId: activity.id, note: '过期' }), /已结束/);
  const newWork = invoke(db, 'updateMember', { ...self, activity: 'report', note: '合并检查结果' });
  assert.equal(newWork.activity.label, '整理汇报');
  assert.match(newWork.reportHint, /report.*1–2 句.*60 字/);
  invoke(db, 'updateMember', { ...self, activity: 'finish', activityId: newWork.activity.id });
  assert.equal(status(p.leadId).capacity.active, 0);
});

test('项目汇报只给发送人写法提示，保留原文和紧急等级', (t) => {
  const { db, p, projectId } = team(t);
  const send = (text, level = 'normal') => invoke(db, 'report', { actorId: p.leadId, fromId: p.leadId, text, level });
  assert.equal(send('港口场景已通过验收。接下来检查任务系统。').reportHint, undefined);
  assert.equal(send('📦'.repeat(60)).reportHint, undefined);
  assert.match(send('已合并。已打包。已发布。').reportHint, /无需重发/);
  const text = '旧存档无法恢复，暂停发布。' + '详细验证记录'.repeat(15);
  const sent = send(text, 'urgent');
  assert.match(sent.reportHint, /无需重发/);
  const rows = invoke(db, 'snapshot', { projectId, view: 'reports' }).items;
  assert.equal(rows.length, 4);
  assert.equal(rows[0].text, text);
  assert.equal(rows[0].reportHint, undefined);
  assert.equal(rows[0].level, 'urgent');
  assert.equal(rows[0].toId, null);
});

test('进度摘要提醒过长备注，原文、阶段交接和验收登记保持完整', (t) => {
  const { db, projectId, a, m, n, assign } = team(t);
  const w = assign(m, '恢复存档', { actorId: a.leadId, reviewerId: n.id, phases: ['analysis', 'development'] });
  const args = { packId: w.id, actorId: m.id };
  invoke(db, 'startPack', args);
  const update = (progress, note, extra = {}) => invoke(db, 'progressPack', { ...args, progress, note, ...extra });
  assert.equal(invoke(db, 'progressPack', { ...args, progress: 5 }).noteHint, undefined);
  assert.equal(update(10, '已定位原因。正在检查旧存档。').noteHint, undefined);
  const current = update(15, '📦'.repeat(32));
  assert.equal(current.noteHint, undefined);
  const note = '已定位原因。' + '详细检查记录'.repeat(20);
  const result = update(20, note, { nextPhase: 'development', expectedUpdatedAt: current.updatedAt });
  assert.match(result.noteHint, /无需重发.*32 字/);
  assert.equal(result.requiresStart, false);
  assert.equal(result.phase, 'development');
  const events = invoke(db, 'snapshot', { projectId, packId: w.id, view: 'events' }).items;
  assert.equal(events.filter((e) => e.text.endsWith(note)).length, 1);
  assert.ok(!events.some((e) => e.text.includes('无需重发')));
  const output = invoke(db, 'submitPack', { ...args, output: note });
  assert.equal(output.noteHint, undefined);
  const review = invoke(db, 'updateMember', {
    memberId: n.id, actorId: n.id, packId: w.id, activity: 'review', expectedRevision: output.revision,
    note: '已启动。已登录。正在检查。',
  });
  assert.match(review.noteHint, /1–2 句/);
  assert.equal(review.activity.note, '已启动。已登录。正在检查。');
});

test('下一步只随本次进度记录，省略时兼容旧客户端，也不触发阶段切换', (t) => {
  const { db, projectId, a, m, assign } = team(t);
  const w = assign(m, '核对预览', { actorId: a.leadId, phases: ['analysis', 'build'] });
  const args = { packId: w.id, actorId: m.id };
  const events = () => invoke(db, 'snapshot', { projectId, packId: w.id, view: 'events' }).items;
  invoke(db, 'startPack', args);
  const note = '四张展示图和三份正式预览均与验收记录相符。';
  const old = invoke(db, 'progressPack', { ...args, progress: 22, note });
  assert.match(old.nextActionHint, /无需重发.*nextAction/);
  assert.ok(events()[0].text.endsWith(note));
  const count = events().length;
  const current = invoke(db, 'progressPack', {
    ...args, progress: 22, note, nextAction: '核对临时文件清单',
  });
  assert.equal(current.status, 'working');
  assert.equal(current.phase, 'analysis');
  assert.equal(current.nextActionHint, undefined);
  assert.equal(events().length, count + 1);
  assert.ok(events()[0].text.endsWith(note + '\n下一步 · 核对临时文件清单'));
  const paused = invoke(db, 'progressPack', {
    ...args, progress: 55, nextAction: '生成 Windows 安装包', nextPhase: 'build', expectedUpdatedAt: current.updatedAt,
  });
  assert.equal(paused.requiresStart, true);
  assert.equal(paused.status, 'todo');
  assert.ok(events()[0].text.endsWith('等待启动构建\n下一步 · 生成 Windows 安装包'));
});

test('只在阶段交接时提醒临时调度用语，原文保留且无需重发', (t) => {
  const { db, projectId, a, m, assign } = team(t);
  const w = assign(m, '生成安装包', { actorId: a.leadId, phases: ['development', 'build', 'verify'] });
  const args = { packId: w.id, actorId: m.id };
  invoke(db, 'startPack', args);
  const note = '修复已完成，等待本机更新放行。';
  const current = invoke(db, 'progressPack', { ...args, progress: 40, note: '正在复现问题，等待启动。' });
  assert.equal(current.noteHint, undefined);
  const paused = invoke(db, 'progressPack', {
    ...args, progress: 55, note, nextPhase: 'build', expectedUpdatedAt: current.updatedAt,
  });
  assert.equal(paused.requiresStart, true);
  assert.match(paused.noteHint, /无需重发.*只写已完成的事/);
  const events = invoke(db, 'snapshot', { projectId, packId: w.id, view: 'events' }).items;
  assert.equal(events.filter((e) => e.text.endsWith(note)).length, 1);
  const started = invoke(db, 'startPack', { ...args, expectedUpdatedAt: paused.updatedAt });
  const next = invoke(db, 'progressPack', {
    ...args, progress: 80, note: '已修复等待启动过久的问题。', nextPhase: 'verify', expectedUpdatedAt: started.updatedAt,
  });
  assert.equal(next.requiresStart, false);
  assert.equal(next.noteHint, undefined);
});

test('分阶段任务保留原任务的进度与验收关系，只有重活阶段按整机名额重新申请', (t) => {
  const { db, p, projectId, a, m, n, assign, status, start, submit } = team(t);
  const old = assign(m, '修复存档', { workload: 'heavy', reviewerId: n.id });
  const args = { packId: old.id, actorId: m.id };
  const plan = { packId: old.id, actorId: a.leadId, phases: ['analysis', 'development', 'build', 'verify', 'report'] };
  assert.throws(() => invoke(db, 'updatePack', { ...plan, phases: ['analysis'] }), /保留/);
  assert.throws(() => invoke(db, 'updatePack', { ...plan, actorId: m.id }), /负责人/);
  assert.throws(() => invoke(db, 'updatePack', { ...plan, phases: ['analysis', 'analysis'] }), /重复/);
  const next = invoke(db, 'updatePack', plan);
  assert.equal(next.workload, 'normal');
  assert.equal(status(p.leadId).dispatch[0].phase, 'analysis');
  const busy = assign(n, '其他构建', { workload: 'heavy' });
  start(busy);
  let state = invoke(db, 'startPack', args);
  const change = (nextPhase, progress, extra = {}) => invoke(db, 'progressPack', {
    ...args, progress, nextPhase, expectedUpdatedAt: state.updatedAt, ...extra,
  });
  assert.throws(() => change('build', 20), /紧邻/);
  assert.throws(() => change('development', 20, { actorId: p.leadId }), /仅执行人/);
  assert.throws(() => change('development', 20, { expectedUpdatedAt: old.updatedAt }), /已变更/);
  assert.throws(() => submit(old), /未完成的阶段/);
  state = change('development', 22);
  assert.equal(state.requiresStart, false);
  assert.equal(status(m.id).working.items[0].nextPhase, 'build');
  assert.equal(status(m.id).capacity.heavy.active, 1);
  state = change('build', 60);
  assert.equal(state.requiresStart, true);
  assert.equal(state.status, 'todo');
  assert.equal(status(m.id).held.items[0].resumePhase, true);
  assert.equal(status(m.id).capacity.active, 1);
  assert.throws(() => invoke(db, 'startPack', args), /高负载/);
  const log = invoke(db, 'heavyLog', { projectId });
  assert.equal(log.items[0].phase, 'build');
  assert.equal(invoke(db, 'snapshot', { projectId, packId: old.id }).progress, 60);
  submit(busy);
  assert.equal(status(p.leadId).dispatch[0].resumePhase, true);
  assert.throws(() => invoke(db, 'updatePack', { ...plan, workload: 'normal' }), /重置/);
  state = invoke(db, 'startPack', { ...args, expectedUpdatedAt: state.updatedAt });
  assert.equal(state.progress, 60);
  state = change('verify', 80);
  assert.equal(state.status, 'working');
  assert.equal(status(m.id).capacity.heavy.active, 1);
  state = change('report', 95);
  assert.equal(state.status, 'working');
  assert.equal(status(m.id).capacity.heavy.active, 0);
  const delivered = invoke(db, 'submitPack', { ...args, output: '存档读写已验证' });
  assert.equal(delivered.revision, 1);
  assert.equal(delivered.reviewerId, n.id);
  const returned = invoke(db, 'reviewPack', { packId: old.id, actorId: n.id, accept: false, feedback: '缺少旧版样本' });
  assert.equal(returned.handoff.memberId, m.id);
  assert.equal(returned.phase, 'analysis');
  assert.equal(returned.workload, 'normal');
  assert.equal(status(p.leadId).progress.total, 2);
});

test('分阶段基准测试与只读分析并行，禁止开发、构建抢跑，解除后按原任务恢复', (t) => {
  const { db, p, a, b, m, n, x, status, diff, assign, start, submit } = team(t);
  const measure = assign(x, '实测', { actorId: b.leadId, phases: ['benchmark', 'report'] });
  const dev = assign(m, '开发', { actorId: a.leadId, phases: ['analysis', 'development', 'check'] });
  const normal = assign(n, '常规工作');
  const batch = status(p.leadId).dispatch;
  assert.deepEqual(batch.map((row) => row.phase), ['benchmark', 'analysis']);
  start(normal);
  assert.throws(() => start(measure), /性能基准/);
  submit(normal);
  const running = start(measure);
  const other = assign(n, '构建', { workload: 'heavy' });
  assert.throws(() => start(other), /性能基准/);
  assert.equal(status(a.leadId).capacity.heavy.benchmarkActive, true);
  const analyzing = start(dev);
  const queued = invoke(db, 'progressPack', {
    packId: dev.id, actorId: m.id, progress: 30, expectedUpdatedAt: analyzing.updatedAt, nextPhase: 'development',
  });
  assert.equal(queued.requiresStart, true);
  assert.throws(() => start(dev), /性能基准/);
  const waiting = status(m.id);
  assert.equal(waiting.held.items[0].phase, 'development');
  assert.equal(waiting.dispatch.length, 0);
  invoke(db, 'progressPack', { packId: measure.id, actorId: x.id, progress: 88, nextPhase: 'report', expectedUpdatedAt: running.updatedAt });
  assert.match(diff(waiting.cursor, m.id).refresh, /dispatch/);
  assert.equal(status(m.id).dispatch[0].phase, 'development');
  assert.equal(start(dev).progress, 30);
});

test('分阶段任务不绕过依赖；主动暂停、受阻恢复都保留阶段', (t) => {
  const { db, p, a, n, m, assign, status, start, submit, write } = team(t);
  const base = assign(n, '前置');
  const w = assign(m, '研发', { actorId: p.leadId, dependsOn: [base.id], phases: ['analysis', 'development', 'check'] });
  assert.throws(() => start(w), /前置任务/);
  start(base);
  submit(base);
  write('reviewPack', { packId: base.id, actorId: a.leadId, accept: true });
  const active = start(w);
  const args = { packId: w.id, actorId: m.id };
  assert.throws(() => invoke(db, 'progressPack', { ...args, progress: 20, nextPhase: 'development' }), /expectedUpdatedAt/);
  const checkpoint = invoke(db, 'progressPack', {
    ...args, progress: 20, nextPhase: 'development', pauseAfterPhase: true, expectedUpdatedAt: active.updatedAt,
  });
  assert.equal(checkpoint.requiresStart, true);
  assert.equal(status(p.leadId).capacity.active, 0);
  start(w);
  invoke(db, 'blockPack', { ...args, reason: '等待接口' });
  assert.equal(start(w).phase, 'development');
});

test('美术建议独立于研发，按需建组并用 high 派工，尊重显式选择', (t) => {
  const { db, write } = team(t);
  const { id: projectId, leadId: actorId } = invoke(db, 'createProject', {
    name: '场景素材', hasDevelopment: false, hasArt: true,
  });
  const status = (memberId = actorId) => invoke(db, 'status', { projectId, memberId, limit: 1 });
  const first = status();
  assert.equal(first.engineering, undefined);
  assert.equal(first.art.state, 'missing');
  assert.equal(first.art.recommended, true);
  assert.equal(first.art.effort, 'high');
  assert.throws(() => invoke(db, 'updateProject', { projectId, hasArt: false }), /actorId/);
  const d = invoke(db, 'createDepartment', { projectId, actorId, name: '视觉体验', discipline: 'art', sessionId: 'art-lead' });
  assert.equal(status().art.state, 'noWorkers');
  assert.match(invoke(db, 'changes', { projectId, memberId: actorId, cursor: first.cursor }).refresh, /status/);
  const art = { actorId: d.leadId, departmentId: d.id, role: '场景设计师' };
  const m = invoke(db, 'createMember', { ...art, name: '小青', sessionId: 'art-1' });
  assert.equal(m.effort, 'high');
  assert.equal(status().art.state, 'staffed');
  assert.equal(status(d.leadId).art, undefined);
  assert.equal(status(m.id).art, undefined);
  assert.equal(status(d.leadId).delegation.checkEffort, undefined);
  const teamView = invoke(db, 'snapshot', { projectId, view: 'team' });
  assert.match(teamView.staffingHint, /建议设独立美术组/);
  assert.equal(teamView.members.items.find((m) => m.id === d.leadId).effort, 'high');
  assert.equal(invoke(db, 'updateMember', { actorId, memberId: m.id, effort: 'high' }).effortHint, undefined);
  const other = invoke(db, 'createMember', { ...art, name: '远山', effort: 'xhigh' });
  assert.equal(other.effort, 'xhigh');
  assert.equal(status().art.state, 'unbound');
  const task = write('createPack', { projectId, assigneeId: m.id, title: '完整山景' });
  assert.equal(task.reviewerId, d.leadId);
  assert.equal(status().dispatch[0].thinking, 'high');
  invoke(db, 'updateProject', { projectId, actorId, hasDevelopment: true });
  assert.equal(status().engineering.quality.state, 'missing');
  assert.equal(status().art.workers, 2);
  invoke(db, 'updateProject', { projectId, actorId, hasArt: false });
  assert.equal(status().art, undefined);
  assert.equal(status().engineering.architecture.state, 'missing');
});

test('旧版美术组先核对再补标，不创建重复部门或改写已有成员', (t) => {
  const { db, projectId, p, a, m, status, join } = team(t);
  const tag = (discipline) => invoke(db, 'updateDepartment', { actorId: p.leadId, departmentId: a.id, discipline });
  tag('other');
  const before = status().art;
  assert.equal(before.state, 'confirm');
  assert.equal(before.departmentId, a.id);
  assert.equal(before.source, 'inferred');
  tag('art');
  assert.equal(status().art.state, 'unbound');
  assert.equal(status(m.id).members.items[0].effort, m.effort);
  assert.equal(join(a.id, '新美术').effort, 'high');
  assert.equal(db.call('snapshot', { projectId }).departments.length, 2);
  const clean = invoke(db, 'createProject', { name: '服务端', hasDevelopment: true });
  assert.equal(invoke(db, 'status', { projectId: clean.id }).art, undefined);
});

test('研发建组提示区分待确认、缺岗和会话缺口，跨页统计且只在项目范围返回', (t) => {
  const { db, p, projectId, a, m, status, diff, join } = team(t);
  const actorId = p.leadId;
  const before = status(actorId);
  assert.equal(before.engineering.source, 'inferred');
  assert.equal(before.engineering.quality.state, 'missing');
  assert.equal(before.engineering.architecture.state, 'missing');
  assert.equal(status(a.leadId).engineering, undefined);
  assert.equal(status(m.id).engineering, undefined);
  const plan = () => status(actorId, { limit: 1 }).engineering;
  const qa = invoke(db, 'createDepartment', { projectId, actorId, name: '测试部' });
  assert.equal(plan().quality.state, 'confirm');
  assert.equal(plan().quality.departmentId, qa.id);
  const tag = { departmentId: qa.id, discipline: 'quality' };
  assert.throws(() => invoke(db, 'updateDepartment', tag), /actorId/);
  assert.throws(() => invoke(db, 'updateDepartment', { ...tag, actorId: m.id }), /负责人/);
  invoke(db, 'updateDepartment', { ...tag, actorId });
  assert.equal(plan().quality.state, 'noWorkers');
  join(qa.id, '验收员');
  assert.deepEqual(plan().quality, { state: 'unbound', departmentId: qa.id, workers: 1, unbound: 1 });
  invoke(db, 'updateMember', { memberId: qa.leadId, actorId, sessionId: 'qa-lead', expectedSessionId: '' });
  const arch = invoke(db, 'createDepartment', {
    actorId, projectId, name: '工程评审', discipline: 'architecture', sessionId: 'arch-lead',
  });
  join(arch.id, '审查员');
  assert.equal(plan().quality.state, 'staffed');
  assert.equal(plan().architecture.state, 'staffed');
  assert.equal(plan().architecture.departmentId, arch.id);
  const changed = diff(before.cursor, actorId);
  assert.match(changed.refresh, /status/);
  assert.equal(diff(changed.cursor, actorId).refresh, undefined);
  invoke(db, 'updateProject', { projectId, actorId, hasDevelopment: false });
  assert.equal(plan(), undefined);
  invoke(db, 'updateProject', { projectId, actorId, hasDevelopment: true });
  assert.equal(plan().source, 'declared');
});

test('研发项目可在建组前识别，非研发项目不因测试部门名称而触发', (t) => {
  const { db } = team(t);
  const project = invoke(db, 'createProject', { name: '混合交付', hasDevelopment: true });
  assert.equal(invoke(db, 'status', { projectId: project.id }).engineering.quality.state, 'missing');
  const art = invoke(db, 'createProject', { name: '美术' });
  const projectId = art.id;
  const d = invoke(db, 'createDepartment', { projectId, name: '测试组' });
  assert.equal(invoke(db, 'status', { projectId }).engineering, undefined);
  invoke(db, 'createMember', { departmentId: d.id, name: '甲', role: '前端开发工程师' });
  assert.equal(invoke(db, 'status', { projectId }).engineering.source, 'inferred');
  invoke(db, 'updateDepartment', { departmentId: d.id, actorId: art.leadId, discipline: 'other' });
  assert.equal(invoke(db, 'status', { projectId }).engineering, undefined);
});

test('研发只按确认的部门职能分配质量验收，优先已绑定且待办少的一线成员', (t) => {
  const { db, p, projectId, a, b, m, x, assign, join, write } = team(t);
  const declare = (departmentId, discipline) =>
    invoke(db, 'updateDepartment', { actorId: p.leadId, departmentId, discipline });
  const task = (extra) => assign(x, '客户端修复', { actorId: b.leadId, ...extra });
  const qa = write('createDepartment', { projectId, name: '质量组' });
  declare(b.id, 'development');
  const existing = task();
  assert.equal(existing.reviewerId, b.leadId);
  declare(qa.id, 'quality');
  assert.throws(() => task(), /补岗/);
  write('createMember', { departmentId: qa.id, name: '待绑定', role: '验收员' });
  const first = join(qa.id, '甲验');
  const second = join(qa.id, '乙验');
  assert.equal(task().reviewerId, first.id);
  assert.equal(task().reviewerId, second.id);
  assert.equal(task({ reviewerId: second.id }).reviewerId, second.id);
  for (const reviewerId of [b.leadId, qa.leadId, p.leadId, m.id])
    assert.throws(() => task({ reviewerId }), /质量组一线/);
  assert.throws(() => task({ reviewerId: x.id }), /验收自己/);
  assert.equal(assign(m, '美术专项').reviewerId, a.leadId);
  assert.equal(write('getPack', { packId: existing.id }).reviewerId, b.leadId);
  declare(b.id, 'auto');
  assert.equal(task().reviewerId, b.leadId);
  declare(b.id, 'development');
  write('updateProject', { projectId, actorId: p.leadId, hasDevelopment: false });
  assert.equal(task().reviewerId, b.leadId);
});

test('质量主管只能为本组负责的可编辑研发原任务选择一名本组验收人，不能改内容或接管工作', (t) => {
  const { db, p, projectId, b, x, m, assign, join, write } = team(t);
  const qa = write('createDepartment', { projectId, name: '质量组', discipline: 'quality' });
  const other = write('createDepartment', { projectId, name: '专项质量组', discipline: 'quality' });
  const first = join(qa.id, '甲验');
  const second = join(qa.id, '乙验');
  const third = join(other.id, '丙验');
  write('updateDepartment', { actorId: p.leadId, departmentId: b.id, discipline: 'development' });
  const w = assign(x, '恢复存档', { reviewerId: first.id });
  const change = (extra) => invoke(db, 'updatePack', {
    packId: w.id, actorId: qa.leadId, reviewerId: second.id, ...extra,
  });
  for (const extra of [{ title: '新标题' }, { assigneeId: m.id }, { actorId: first.id }, { reviewerId: third.id },
    { actorId: other.leadId, reviewerId: third.id }, { reviewerId: m.id }])
    assert.throws(() => change(extra), /仅负责人/);
  assert.throws(() => change({ reviewerId: qa.leadId }), /质量组一线/);
  const updated = change();
  assert.equal(updated.reviewerId, second.id);
  assert.equal(updated.assigneeId, x.id);
  assert.equal(change().updatedAt, updated.updatedAt);
  write('startPack', { packId: w.id });
  assert.throws(() => change(), /不可编辑/);
  write('submitPack', { packId: w.id, output: '构建 1' });
  assert.throws(() => change(), /不可编辑/);
  write('reviewPack', { packId: w.id, actorId: second.id, expectedRevision: 1, accept: false, feedback: '旧档读取失败' });
  assert.throws(() => change({ reviewerId: first.id }), /仅负责人/);
  assert.equal(write('getPack', { packId: w.id }).reviewerId, second.id);
});

test('质量组跨部门验收同一研发任务，退回原工程师复验后向质量主管汇报', (t) => {
  const { db, p, projectId, b, x, status } = team(t);
  invoke(db, 'updateProject', { projectId, actorId: p.leadId, hasDevelopment: true });
  invoke(db, 'updateDepartment', { departmentId: b.id, actorId: p.leadId, discipline: 'development' });
  const qa = invoke(db, 'createDepartment', {
    projectId, actorId: p.leadId, name: '质量组', discipline: 'quality', sessionId: 'qa-lead',
  });
  const reviewer = invoke(db, 'createMember', {
    departmentId: qa.id, actorId: qa.leadId, name: '甲验', role: '功能验收', sessionId: 'qa-worker',
  });
  const w = invoke(db, 'createPack', {
    projectId, actorId: b.leadId, assigneeId: x.id, title: '导出与恢复',
    writeScope: '导出和恢复模块', readOnlyScope: '原始样本',
  });
  assert.equal(w.reviewerId, reviewer.id);
  const work = { packId: w.id, actorId: x.id };
  const review = { packId: w.id, actorId: reviewer.id, expectedRevision: 1, accept: true };
  const begin = (expectedRevision) => invoke(db, 'updateMember', {
    actorId: reviewer.id, memberId: reviewer.id, activity: 'review', packId: w.id, expectedRevision,
  });
  invoke(db, 'startPack', work);
  const first = invoke(db, 'submitPack', { ...work, output: 'v1，正常数据导出自检通过' });
  assert.match(first.reviewHint, /无需另建验收单/);
  assert.equal(status(p.leadId).review.items[0].isReviewer, false);
  assert.equal(status(qa.leadId).review.items[0].isReviewer, false);
  assert.equal(status(qa.leadId).review.onStart, undefined);
  assert.equal(status(p.leadId).review.onStart, undefined);
  assert.equal(status(reviewer.id).review.items[0].isReviewer, true);
  assert.match(status(reviewer.id).review.onStart, /expectedRevision/);
  assert.match(status(p.leadId).delegation.review, /抽看整体.*质量组补验/);
  assert.equal(status(reviewer.id).review.items[0].forScope, true);
  assert.equal(status(b.leadId).review.items[0].forScope, false);
  assert.throws(() => invoke(db, 'reviewPack', { packId: w.id, actorId: reviewer.id, accept: true }), /expectedRevision/);
  const registration = begin(1);
  assert.equal(begin(1).activity.id, registration.activity.id);
  assert.match(registration.reviewHint, /复用同版.*按风险/);
  assert.throws(() => invoke(db, 'updateMember', {
    actorId: reviewer.id, memberId: reviewer.id, activity: 'progress', activityId: registration.activity.id,
    note: '逐文件明细'.repeat(60),
  }), /240.*摘要.*reviewPack.feedback/);
  assert.throws(() => invoke(db, 'reviewPack', { ...review, actorId: b.leadId }), /指定验收人/);
  const redo = invoke(db, 'reviewPack', { ...review, accept: false, feedback: '空数据导出后无法恢复，请验证空表。' });
  assert.equal(redo.handoff.memberId, x.id);
  assert.equal(redo.handoff.sessionId, x.sessionId);
  assert.equal(redo.handoff.packId, w.id);
  assert.match(redo.handoff.next, /缺陷和受影响路径/);
  invoke(db, 'startPack', work);
  invoke(db, 'submitPack', { ...work, output: 'v2，空表恢复已复测' });
  assert.throws(() => invoke(db, 'reviewPack', review), /版本已变化/);
  begin(2);
  const accepted = invoke(db, 'reviewPack', { ...review, expectedRevision: 2, feedback: 'v2，复验空表和恢复通过' });
  assert.equal(accepted.status, 'done');
  assert.match(accepted.reviewHint, /抽看整体.*针对性补验/);
  assert.equal(status(p.leadId).progress.accepted, 1);
  assert.equal(status(qa.leadId).review.total, 0);
  assert.equal(status(reviewer.id).activities.total, 0);
  assert.throws(() => invoke(db, 'reviewPack', { ...review, expectedRevision: 2 }), /无需重复签收.*report/);
  const records = invoke(db, 'snapshot', { projectId, packId: w.id, view: 'events' }).items;
  assert.equal(records.filter((e) => e.text.includes('开始验收')).length, 2);
  assert.equal(records.filter((e) => e.text.includes('通过验收')).length, 1);
  const report = invoke(db, 'report', { actorId: reviewer.id, fromId: reviewer.id, text: 'v2 导出和恢复复验通过' });
  assert.equal(report.toId, qa.leadId);
  assert.equal(invoke(db, 'snapshot', { projectId, view: 'packs' }).total, 1);
});

test('架构组交付里程碑审查报告，验收报告不自动关闭研发任务', (t) => {
  const { db, p, projectId, x, assign, status, start, submit } = team(t);
  const arch = invoke(db, 'createDepartment', {
    projectId, actorId: p.leadId, name: '工程评审', discipline: 'architecture', sessionId: 'arch-lead',
  });
  const auditor = invoke(db, 'createMember', {
    departmentId: arch.id, actorId: arch.leadId, name: '阿林', role: '架构审查', sessionId: 'arch-worker',
  });
  const product = assign(x, '集成版本');
  start(product);
  submit(product);
  const audit = invoke(db, 'createPack', {
    projectId, actorId: arch.leadId, assigneeId: auditor.id, title: '集成版本的模块依赖与存储审查',
    writeScope: '无', readOnlyScope: '集成版本与模块源码',
  });
  const work = { packId: audit.id, actorId: auditor.id };
  invoke(db, 'startPack', work);
  invoke(db, 'submitPack', { ...work, output: '版本一重复打包了同一资源，需研发修复后复测产物大小。' });
  invoke(db, 'reviewPack', { packId: audit.id, actorId: arch.leadId, expectedRevision: 1, accept: true });
  assert.equal(status(arch.leadId).progress.accepted, 1);
  assert.equal(status(p.leadId).review.items[0].id, product.id);
  assert.equal(invoke(db, 'snapshot', { projectId, packId: product.id }).status, 'review');
});

test('团队首页提示独立建组和已授权增员，新增部门保留原岗位、会话及在途任务', (t) => {
  const { db, p, projectId, b, x, assign, start, write } = team(t);
  const args = { projectId, actorId: p.leadId };
  const view = (extra) => invoke(db, 'snapshot', { projectId, view: 'team', ...extra });
  const task = assign(x, '修复场景渲染');
  start(task);
  const before = write('snapshot', { projectId });
  const { staffingHint } = view({ limit: 1 });
  assert.match(staffingHint, /新增职能优先独立建组.*createDepartment.*保留原组/);
  assert.match(staffingHint, /若用户已明确授权.*后续新增成员.*不重复确认/);
  assert.equal(view({ offset: 1 }).staffingHint, undefined);
  assert.equal(view({ memberId: x.id }).staffingHint, undefined);
  assert.deepEqual(write('snapshot', { projectId }), before);
  const group = invoke(db, 'createDepartment', { ...args, name: '独立音频审查组', discipline: 'other' });
  const member = invoke(db, 'createMember', { departmentId: group.id, actorId: group.leadId, name: '丙', role: '音频审查' });
  assert.ok(!member.sessionId);
  const after = write('snapshot', { projectId });
  assert.deepEqual(after.departments.find((d) => d.id === b.id), before.departments.find((d) => d.id === b.id));
  assert.deepEqual(after.members.filter((m) => m.departmentId !== group.id), before.members);
  assert.deepEqual(after.packs.find((w) => w.id === task.id), before.packs.find((w) => w.id === task.id));
  const renamed = invoke(db, 'updateDepartment', { departmentId: group.id, actorId: p.leadId, name: '音频审查组' });
  assert.equal(renamed.id, group.id);
  assert.equal(renamed.name, '音频审查组');
});

test('侧栏标题突出姓名，跨页区分同名成员，派工、调度不改变标题或绑定', (t) => {
  const { db, p, projectId, a, b, m, write, status, assign } = team(t);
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
  const assigned = new Set([m.id, a.leadId, p.leadId]);
  assert.deepEqual(view(), all.map((member) => assigned.has(member.id) ? { ...member, status: 'waiting' } : member));
  assert.equal(view({ memberId: m.id })[0].sessionId, m.sessionId);
  assert.ok(!JSON.stringify(status(p.leadId)).includes('suggestedThreadTitle'));
  write('updateProject', { projectId, name: '星河' });
  write('updateMember', { memberId: second.id, role: '界面\n设计师' });
  assert.equal(view({ memberId: second.id })[0].suggestedThreadTitle, '甲 #2 · 界面 设计师｜星河');
});

test('部门人数独立于并发上限，调度按人去重、优先已绑定成员并错开重活', (t) => {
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
  assert.equal(state.dispatch[0].memberStatus, 'waiting');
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

test('管理者不能认领任务、伪装岗位或绕过启动检查，旧任务仅在安全停手后移交', (t) => {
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

test('动态并行的派工、拒绝与恢复一致，手动人数只约束本项目', (t) => {
  const { db, p, projectId, a, m, n, assign, status, diff, start } = team(t);
  const actorId = p.leadId;
  const change = (data) => invoke(db, 'updateProject', { projectId, actorId, ...data });
  let available = 5;
  db.capacity = () => ({
    maxHeavy: 4,
    workers: { active: 1, available, max: 1 + available, reason: '整机繁忙' },
  });
  assert.equal(status(actorId).capacity.max, 3);
  assert.throws(() => change({ autoActive: true, maxActive: 3 }), /选择一项/);
  assert.throws(() => invoke(db, 'updateProject', { projectId, autoActive: true }), /actorId/);
  assert.throws(() => change({ actorId: m.id, autoActive: true }), /负责人/);
  assert.equal(change({ autoActive: true }).autoActive, true);
  assert.equal(status(actorId).capacity.max, 5);
  const first = assign(m, '资源审查');
  const second = assign(n, '复验');
  start(first);
  available = 0;
  const held = status(a.leadId);
  assert.equal(held.capacity.max, 1);
  assert.equal(held.dispatch.length, 0);
  assert.equal(held.held.items[0].reason, '整机繁忙');
  assert.throws(() => start(second), /整机繁忙/);
  assert.equal(db.call('getPack', { packId: first.id }).status, 'working');
  available = 3;
  const recovered = diff(held.cursor, a.leadId);
  assert.deepEqual(recovered.events, []);
  assert.match(recovered.refresh, /dispatch/);
  assert.equal(diff(recovered.cursor, a.leadId).refresh, undefined);
  assert.equal(status(a.leadId).dispatch[0].packId, second.id);
  assert.equal(change({ maxActive: 1 }).autoActive, false);
  assert.throws(() => start(second), /人同时工作/);
  change({ autoActive: true });
  assert.equal(start(second).status, 'working');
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

test('决策快照按组织层级计算，分离直属汇报、并发、阻塞、验收与可执行任务', (t) => {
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
