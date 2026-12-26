'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../core/store.cjs');
const { invoke } = require('../bridge/tools.cjs');
function setup(t) {
  const db = new Store(':memory:', { capacity: () => ({ maxHeavy: 1 }) });
  t.after(() => db.close());
  const p = db.call('createProject', { name: '例行检查' }),
    projectId = p.id;
  const a = db.call('createDepartment', { projectId, name: '界面' }),
    b = db.call('createDepartment', { projectId, name: '业务' });
  const w = db.call('createMember', { departmentId: a.id, name: '甲', role: '设计' });
  const read = (args = {}) => invoke(db, 'context', { projectId, ...args });
  const save = (args) => invoke(db, 'saveContext', { projectId, actorId: p.leadId, ...args });
  const status = (memberId) => invoke(db, 'status', { projectId, memberId });
  const changes = (memberId, cursor) => invoke(db, 'changes', { projectId, memberId, cursor });
  return { db, p, projectId, a, b, w, read, save, status, changes };
}
test('只由项目负责人通过 MCP 发布，读者按项目和部门读取，来源仅作文本', (t) => {
  const { db, p, projectId, a, b, w, read, save, status } = setup(t);
  const args = { title: '运行环境', content: '规范正文', source: 'docs/rules.md' };
  assert.throws(() => invoke(db, 'saveContext', { projectId, ...args }), /actorId/);
  for (const actorId of [a.leadId, w.id])
    assert.throws(() => save({ ...args, actorId, departmentId: a.id }), /负责人/);
  const note = save(args);
  assert.throws(() => save(args), /标题/);
  assert.throws(() => save({ ...args, content: '  ' }), /content/);
  const art = save({ ...args, departmentId: a.id, title: '仅界面部' });
  const other = save({ ...args, departmentId: b.id, title: '仅业务部' });
  assert.equal(read().total, 3);
  assert.equal(read({ memberId: w.id }).total, 2);
  assert.equal(read({ memberId: p.leadId, departmentId: a.id }).total, 2);
  assert.equal(read({ limit: 1, offset: 1 }).items[0].id, art.id);
  assert.deepEqual(read({ contextId: note.id, memberId: w.id }), note);
  assert.throws(() => read({ contextId: other.id, memberId: w.id, version: 1 }), /范围/);
  assert.throws(() => read({ memberId: w.id, departmentId: b.id }), /不匹配/);
  assert.doesNotMatch(JSON.stringify(status(w.id)), /仅业务部|规范正文|docs\/rules/);
  assert.doesNotMatch(JSON.stringify(read()), /规范正文/);
  const foreign = db.call('createProject', { name: '其他项目' });
  assert.equal(read({ projectId: foreign.id }).total, 0);
  assert.throws(() => read({ projectId: foreign.id, contextId: note.id }), /范围/);
  assert.throws(() => save({ actorId: foreign.leadId, ...args }), /不属于/);
});
test('版本冲突、历史、空变更、归档和恢复均保留原记录', (t) => {
  const { db, projectId, save, read, a } = setup(t);
  const first = save({ title: '模板', content: '版本一' });
  const contextId = first.id;
  const update = { contextId, expectedVersion: 1, content: '版本二' };
  assert.throws(() => save({ contextId, content: '缺失版本' }), /版本/);
  assert.throws(() => save({ ...update, departmentId: a.id }), /范围/);
  assert.equal(save(update).version, 2);
  assert.throws(() => save(update), /版本/);
  assert.equal(save({ ...update, expectedVersion: 2 }).version, 2);
  assert.equal(read({ contextId, version: 1 }).content, '版本一');
  assert.deepEqual(
    read({ contextId, history: true }).items.map((x) => x.version),
    [2, 1],
  );
  assert.ok(!('content' in read({ contextId, history: true }).items[0]));
  const archived = save({ contextId, expectedVersion: 2, archived: true });
  assert.equal(read().total, 0);
  assert.equal(read({ includeArchived: true }).total, 1);
  assert.equal(read({ since: first.revision }).items[0].archived, true);
  assert.equal(save({ contextId, expectedVersion: archived.version, archived: false }).content, '版本二');
  db.call('updateProject', { projectId, archived: true });
  assert.throws(() => save({ contextId, expectedVersion: 4, archived: true }), /归档/);
  assert.equal(read().total, 1);
});
test('即使没有个人任务事件，changes 仍能发现项目规范与本部门变更，不重复提醒', (t) => {
  const { p, a, b, w, save, read, status, changes } = setup(t);
  const initial = status(w.id);
  const x = save({ title: '共用', content: '内容' });
  save({ departmentId: b.id, title: '其他部门', content: '内部' });
  const y = save({ departmentId: a.id, title: '测试', content: '尺寸' });
  const diff = changes(w.id, initial.cursor);
  assert.deepEqual(diff.events, []);
  assert.deepEqual(diff.context, { since: 0, revision: y.revision });
  assert.equal(read({ memberId: w.id, since: diff.context.since }).total, 2);
  assert.equal(changes(w.id, diff.cursor).context, undefined);
  save({ departmentId: b.id, title: '无关', content: '无关' });
  assert.equal(changes(w.id, diff.cursor).context, undefined);
  save({ contextId: x.id, expectedVersion: 1, archived: true });
  const next = changes(w.id, diff.cursor);
  assert.equal(read({ memberId: w.id, since: next.context.since }).items[0].archived, true);
  assert.equal(status(w.id).context.total, 1);
  assert.equal(status(p.leadId).context.total, 3);
});
