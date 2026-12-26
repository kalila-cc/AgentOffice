'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Store } = require('../core/store.cjs');
const { createRunner } = require('../runner/index.cjs');
const { createQueue } = require('../runner/queue.cjs');

const flush = () => new Promise((resolve) => setImmediate(resolve));

function fixture(t, options = {}) {
  const root = path.resolve(__dirname, '../runner');
  const dir = fs.mkdtempSync(path.join(root, '.queue-'));
  const cwd = path.join(dir, '工作目录');
  fs.mkdirSync(cwd);
  const store = new Store(':memory:', {
    capacity: options.capacity || (({ activeHeavy }) => ({ activeHeavy, maxHeavy: 1 })),
  });
  const project = store.call('createProject', { name: '测试', maxActive: options.maxActive || 2 });
  const projectId = project.id;
  const dep = store.call('createDepartment', { name: '研发部', projectId });
  const worker = (name) => store.call('createMember', { departmentId: dep.id, name, role: '工程师' });
  const first = worker('A');
  const second = worker('B');
  const pack = (assignee, dependsOn = []) =>
    store.call('createPack', {
      projectId,
      title: '包装设计 ' + assignee.name,
      assigneeId: assignee.id,
      dependsOn,
    }).id;
  const base = pack(first);
  const packId = pack(second, options.noDependency ? [] : [base]);
  const calls = [],
    events = [];
  const runner = createRunner({
    store,
    dataDir: path.join(dir, 'data'),
    execute(job) {
      calls.push(job);
      job.onThread(job.threadId || randomUUID());
      if (options.fail) throw new Error('模拟服务异常');
      return { status: 'submitted', summary: '已完成', files: [], verification: '通过' };
    },
  });
  const queue = createQueue({
    store,
    runner,
    onChange(event) {
      if (event) events.push(event);
      if (options.reentrant) queue.tick();
    },
  });
  t.after(async () => {
    queue.close();
    await runner.close();
    store.close();
    assert.equal(path.dirname(dir), root);
    assert.match(path.basename(dir), /^\.queue-\w+$/);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const deliverBase = () => {
    store.call('startPack', { packId: base });
    store.call('submitPack', { packId: base, output: '已提交规范' });
    store.call('reviewPack', { packId: base, accept: true });
  };
  return {
    cwd,
    store,
    runner,
    queue,
    events,
    calls,
    projectId,
    dep,
    base,
    packId,
    first,
    second,
    pack,
    deliverBase,
  };
}

test('approval waits for final dependency acceptance, fires once and omits the private folder from list()', async (t) => {
  const { queue, cwd, store, base, packId, calls, events } = fixture(t, { reentrant: true });
  assert.deepEqual(queue.enqueue(packId, cwd), { queued: true });
  assert.match(queue.list()[0].reason, /项任务通过验收/);
  assert.ok(!JSON.stringify(queue.list()).includes('工作目录'));
  assert.throws(() => queue.enqueue(packId, cwd), /重复/);
  store.call('startPack', { packId: base });
  store.call('submitPack', { packId: base, output: '参考文档' });
  queue.tick();
  assert.equal(calls.length, 0);
  store.call('reviewPack', { packId: base, accept: true });
  queue.tick();
  queue.tick();
  assert.deepEqual(queue.list(), []);
  await flush();
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /参考文档/);
  assert.equal(store.call('getPack', { packId }).status, 'review');
  assert.equal(events.length, 1);
  assert.equal(events[0].error, false);
});

test('工作同步期间队列不重复派工，暂停登记后保留原委托', async (t) => {
  const { queue, cwd, store, packId, second, calls } = fixture(t, { noDependency: true });
  const self = { actorId: second.id, memberId: second.id };
  const { activity } = store.call('updateMember', { ...self, activity: 'report', note: '整理验收记录' });
  queue.enqueue(packId, cwd);
  assert.match(queue.list()[0].reason, /执行人/);
  queue.tick();
  assert.equal(calls.length, 0);
  store.call('updateMember', { ...self, activity: 'pause', activityId: activity.id });
  queue.tick();
  await flush();
  assert.equal(calls.length, 1);
});

test('waits for the named member, then an available slot, and launches without polling', async (t) => {
  const { queue, cwd, store, packId, first, second, calls } = fixture(t, { noDependency: true, maxActive: 1 });
  store.call('updateMember', { memberId: second.id, status: 'working' });
  queue.enqueue(packId, cwd);
  assert.match(queue.list()[0].reason, /执行人/);
  store.call('updateMember', { memberId: second.id, status: 'sleeping' });
  store.call('updateMember', { memberId: first.id, status: 'working' });
  queue.tick();
  assert.match(queue.list()[0].reason, /工作人数已满/);
  store.call('updateMember', { memberId: first.id, status: 'idle' });
  await flush();
  assert.equal(calls.length, 0);
  queue.tick();
  await flush();
  assert.equal(calls.length, 1);
});

for (const change of ['内容', '指派', '绑定', '岗位', '项目', '部门', '依赖范围', '归档']) {
  test('revokes queued grant on change to ' + change, async (t) => {
    const { queue, cwd, store, projectId, dep, packId, first, second, base, events, calls } = fixture(t);
    queue.enqueue(packId, cwd);
    const memberId = second.id;
    const [op, args] = {
      内容: ['updatePack', { packId, criteria: '变更标准' }],
      指派: ['updatePack', { packId, assigneeId: first.id }],
      绑定: ['updateMember', { memberId, sessionId: randomUUID() }],
      岗位: ['updateMember', { memberId, effort: 'medium' }],
      项目: ['updateProject', { projectId, description: '目标更改' }],
      部门: ['updateDepartment', { departmentId: dep.id, name: '新研发部' }],
      依赖范围: ['updatePack', { packId: base, description: '依赖变更' }],
      归档: ['updateProject', { projectId, archived: true }],
    }[change];
    store.call(op, args);
    queue.tick();
    await flush();
    assert.equal(events.length, 1);
    assert.equal(events[0].error, true);
    assert.equal(queue.list().length, 0);
    assert.equal(calls.length, 0);
  });
}

test('replacement directory at the same path invalidates an outstanding grant', async (t) => {
  const { queue, cwd, packId, deliverBase, events, calls } = fixture(t);
  queue.enqueue(packId, cwd);
  const previous = path.join(path.dirname(cwd), 'original');
  assert.equal(path.dirname(cwd), path.dirname(previous));
  assert.match(path.basename(path.dirname(previous)), /^\.queue-\w+$/);
  fs.renameSync(cwd, previous);
  fs.mkdirSync(cwd);
  deliverBase();
  queue.tick();
  await flush();
  assert.equal(events[0].error, true);
  assert.equal(calls.length, 0);
});

test('manual cancel and application exit do not start any queued work', async (t) => {
  const { queue, cwd, packId, deliverBase, events, calls } = fixture(t);
  queue.enqueue(packId, cwd);
  assert.equal(queue.cancel(packId), true);
  assert.equal(queue.cancel(packId), false);
  queue.enqueue(packId, cwd);
  queue.close();
  deliverBase();
  queue.tick();
  await flush();
  assert.equal(events.length, 1);
  assert.equal(events[0].error, false);
  assert.equal(calls.length, 0);
  assert.throws(() => queue.enqueue(packId, cwd), /关闭/);
});

test('immediate delegation consumes grant even on failure, with no retries', async (t) => {
  const { queue, cwd, packId, store, calls, events } = fixture(t, { noDependency: true, fail: true });
  assert.deepEqual(queue.enqueue(packId, cwd), { queued: false });
  assert.throws(() => queue.enqueue(packId, cwd), /重复/);
  await flush();
  queue.tick();
  queue.tick();
  await flush();
  assert.equal(store.call('getPack', { packId }).status, 'blocked');
  assert.equal(calls.length, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0].error, true);
});

test('global heavy slots span projects and normal work stays runnable', async (t) => {
  const { queue, cwd, packId, base, store, calls } = fixture(t, { noDependency: true });
  const other = store.call('createProject', { name: '另一项目' });
  const dep = store.call('createDepartment', { projectId: other.id, name: '渲染部' });
  const renderer = store.call('createMember', { departmentId: dep.id, name: 'A', role: '灯光' });
  const busy = store.call('createPack', {
    title: '重型渲染',
    projectId: other.id,
    assigneeId: renderer.id,
    workload: 'heavy',
  });
  store.call('startPack', { packId: busy.id });
  store.call('updatePack', { packId, workload: 'heavy' });
  assert.deepEqual(queue.enqueue(packId, cwd), { queued: true });
  assert.equal(queue.list()[0].reason, '高负载任务已达上限');
  assert.deepEqual(queue.enqueue(base, cwd), { queued: false });
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].workload, 'normal');
  assert.match(calls[0].prompt, /普通任务.*blocked/);
  store.call('submitPack', { packId: busy.id, output: '完成渲染' });
  queue.tick();
  queue.tick();
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].workload, 'heavy');
  assert.match(calls[1].prompt, /高负载任务.*最多两个/);
  assert.equal(queue.list().length, 0);
});

for (const reason of ['等待可用内存', '等待 CPU 空闲']) {
  test(reason + ' holds heavy admission until dynamic capacity recovers', async (t) => {
    let maxHeavy = 0;
    const capacity = ({ activeHeavy }) => ({ activeHeavy, maxHeavy, reason: maxHeavy ? '' : reason });
    const { queue, cwd, packId, base, store, calls } = fixture(t, { noDependency: true, capacity });
    store.call('updatePack', { packId, workload: 'heavy' });
    assert.deepEqual(queue.enqueue(packId, cwd), { queued: true });
    assert.equal(queue.list()[0].reason, reason);
    queue.tick();
    assert.deepEqual(queue.enqueue(base, cwd), { queued: false });
    await flush();
    assert.equal(calls.length, 1);
    assert.equal(store.call('getPack', { packId }).status, 'todo');
    maxHeavy = 1;
    queue.tick();
    maxHeavy = 0;
    queue.tick();
    await flush();
    assert.equal(calls.length, 2);
    assert.equal(store.call('getPack', { packId }).status, 'review');
    assert.equal(calls[1].signal.aborted, false);
  });
}

test('switching workload while waiting invalidates authorization', async (t) => {
  const { queue, cwd, packId, store, calls, events, deliverBase } = fixture(t);
  queue.enqueue(packId, cwd);
  store.call('updatePack', { packId, workload: 'heavy' });
  deliverBase();
  queue.tick();
  await flush();
  assert.equal(queue.list().length, 0);
  assert.equal(events[0].error, true);
  assert.equal(calls.length, 0);
});

test('admission race retains one grant without a busy loop or a model retry', async (t) => {
  let reads = 0,
    available = false;
  const capacity = ({ activeHeavy }) => ({
    activeHeavy,
    maxHeavy: ++reads === 1 || available ? 1 : 0,
    reason: '等待可用内存',
  });
  const { queue, cwd, packId, store, calls, events } = fixture(t, {
    noDependency: true,
    capacity,
    reentrant: true,
  });
  store.call('updatePack', { packId, workload: 'heavy' });
  queue.enqueue(packId, cwd);
  await flush();
  assert.equal(queue.list()[0].reason, '等待可用内存');
  assert.equal(store.call('getPack', { packId }).status, 'todo');
  assert.equal(calls.length, 0);
  assert.equal(events.length, 0);
  const afterRefusal = reads;
  await flush();
  assert.equal(reads, afterRefusal);
  available = true;
  queue.tick();
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(events.length, 1);
  assert.equal(queue.list().length, 0);
});

test('a batch of waiting heavy tasks shares one hardware sample per tick', async (t) => {
  let reads = 0;
  const capacity = () => {
    ++reads;
    return { maxHeavy: 0, reason: '等待显卡负载下降' };
  };
  const { queue, cwd, packId, base, store, calls } = fixture(t, { noDependency: true, capacity });
  for (const id of [base, packId]) {
    store.call('updatePack', { packId: id, workload: 'heavy' });
    queue.enqueue(id, cwd);
  }
  const before = reads;
  queue.tick();
  await flush();
  assert.equal(reads, before + 1);
  assert.equal(calls.length, 0);
  assert.deepEqual(
    queue.list().map((x) => x.reason),
    ['等待显卡负载下降', '等待显卡负载下降'],
  );
});
