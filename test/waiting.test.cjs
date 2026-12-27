const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../core/store.cjs');
const { invoke } = require('../bridge/tools.cjs');
const { buildWaits, memberWaits, waitDuration } = require('../ui/waiting.mjs');
const { waitGraph, traceWait } = require('../ui/waitGraph.mjs');

function fixture(t) {
  const db = new Store(':memory:', { capacity: () => ({ maxHeavy: 3 }) });
  t.after(() => db.close());
  const call = (op, args) => db.call(op, args);
  const projectId = call('createProject', { name: '协作测试' }).id;
  const dept = call('createDepartment', { projectId, name: '设计组' });
  const member = (name) => call('createMember', { departmentId: dept.id, name, role: '设计师' }).id;
  const reviewerId = member('小夏');
  const pack = (name, dependsOn = []) => {
    const actorId = member(name);
    const { id: packId } = call('createPack', { projectId, assigneeId: actorId, title: name + '的任务', reviewerId, dependsOn });
    return { actorId, packId };
  };
  const snapshot = () => call('snapshot', { projectId });
  const submit = (task, extra) => invoke(db, 'submitPack', { ...task, output: '自检通过', ...extra });
  const review = (task, expectedRevision = 1) => call('updateMember', {
    actorId: reviewerId, memberId: reviewerId, packId: task.packId, activity: 'review', expectedRevision,
  }).activity;
  const decide = (task, accept, expectedRevision = 1) => call('reviewPack', {
    actorId: reviewerId, packId: task.packId, accept, expectedRevision, feedback: accept ? '已检查' : '修正裁切',
  });
  return { db, call, snapshot, pack, reviewerId, leadId: dept.leadId, submit, review, decide };
}

// Give the isolated snapshot deterministic, distinct times without sleeps.
function timed(snapshot) {
  const data = snapshot();
  const start = Date.now() - 600000;
  data.events.forEach((e, i) => { e.createdAt = new Date(start - i * 10000).toISOString(); });
  return data;
}

test('chain waits by task, merge shared evidence, and keep parallel branches separate', () => {
  const task = (id, assigneeId) => ({ id, assigneeId });
  const release = task('release', 'one'), film = task('film', 'one');
  const bridge = task('bridge', 'two'), trees = task('trees', 'three'), other = task('other', 'qa');
  const link = (p, target, kind = 'dependency') => ({
    p, target, fromId: p.assigneeId, toId: target?.assigneeId ?? 'qa', kind, key: p.id + '/' + (target?.id ?? kind),
  });
  const rows = [link(release, film), link(release, trees), link(release, bridge),
    link(trees, null, 'review'), link(bridge, film, 'evidence'), link(other, null, 'blocked')];
  const { edges, nodes } = waitGraph(rows);
  const cards = nodes.filter((n) => n.task);
  assert.equal(cards.length, 5);
  assert.equal(cards.filter((n) => n.task.assigneeId === 'one').length, 2);
  assert.equal(edges[0].to, edges[4].to);
  assert.equal(edges[0].to.incoming.length, 2);
  assert.equal(edges[2].to, edges[4].from);
  assert.equal(edges[1].to, edges[3].from);
  assert.notEqual(edges[3].to, edges[5].from);
  assert.ok(edges.every((e) => e.from.level < e.to.level));
  assert.equal(Math.abs(edges[0].lane - edges[4].lane), 1);
  assert.deepEqual([...traceWait([edges[2]])].map((e) => e.row), [rows[2], rows[4]]);
  const filtered = waitGraph(rows, (r) => r === rows[3]);
  assert.deepEqual(filtered.edges.map((e) => e.row), [rows[1], rows[3]]);
  assert.equal(waitGraph(rows, () => false).nodes.length, 0);
});

test('a shared dependency expands once and a circular evidence wait terminates visibly', () => {
  const a = { id: 'a' }, b = { id: 'b' }, c = { id: 'c' }, d = { id: 'd' };
  const links = [{ p: a, target: c }, { p: b, target: c }, { p: c, target: d }];
  const graph = waitGraph(links);
  assert.equal(graph.nodes.length, 4);
  assert.equal(graph.lanes, 2);
  assert.equal(traceWait([graph.edges[2]]).size, 3);
  const cycle = waitGraph([...links, { p: d, target: c, kind: 'evidence', key: 'back' }]);
  assert.equal(cycle.edges.length, 4);
  assert.equal(cycle.nodes.filter((n) => n.loop).length, 1);
  assert.equal(cycle.nodes.find((n) => n.loop).end.target.id, 'c');
  assert.ok(cycle.nodes.every((n) => Number.isFinite(n.lane)));
});

test('each waiter keeps one recent link, restoring an older final review at its original time', (t) => {
  const { call, pack, snapshot, leadId, reviewerId, submit, decide } = fixture(t);
  const a = pack('素材'), b = pack('动效'), final = pack('总验收', [a.packId, b.packId]);
  const projectId = snapshot().project.id;
  const next = call('createPack', { projectId, assigneeId: final.actorId, title: '修订', reviewerId });
  const update = { actorId: leadId, packId: next.id };
  call('updatePack', { ...update, dependsOn: [a.packId] });
  call('updatePack', { ...update, dependsOn: [a.packId, b.packId] });
  call('updatePack', { actorId: leadId, packId: final.packId, title: '总验收改名' });
  const data = timed(snapshot);
  const { latestByMember, byTask } = buildWaits(data);
  assert.equal(latestByMember.size, 1);
  assert.equal(latestByMember.get(final.actorId).p.id, next.id);
  assert.equal(latestByMember.get(final.actorId).target.id, b.packId);
  assert.equal(byTask.get(next.id).length, 2);
  const since = byTask.get(final.packId)[0].since;
  call('updatePack', { ...update, dependsOn: [] });
  const after = snapshot();
  const starts = new Map(data.events.map((e) => [e.id, e.createdAt]));
  for (const e of after.events) e.createdAt = starts.get(e.id) ?? e.createdAt;
  const restored = buildWaits(after).latestByMember.get(final.actorId);
  assert.equal(restored.p.id, final.packId);
  assert.equal(restored.since, since);
  for (const task of [a, b]) {
    call('startPack', task);
    submit(task);
    decide(task, true);
  }
  assert.equal(buildWaits(snapshot()).latestByMember.size, 0);
});

test('two waiters share one reviewer card with separate times, states and selection paths', (t) => {
  const { call, pack, snapshot, reviewerId, submit, review } = fixture(t);
  const a = pack('小周'), b = pack('小云');
  for (const task of [a, b]) {
    call('startPack', task);
    submit(task);
  }
  review(a);
  const data = timed(snapshot);
  const { latestByMember } = buildWaits(data);
  assert.deepEqual([...latestByMember.keys()], [b.actorId, a.actorId]);
  const rows = [...latestByMember.values()];
  const { nodes, edges } = waitGraph(rows);
  assert.equal(nodes.length, 3);
  assert.equal(edges[0].to, edges[1].to);
  assert.equal(edges[0].to.end.toId, reviewerId);
  assert.equal(edges[0].row.kind, 'review');
  assert.equal(edges[1].row.kind, 'result');
  assert.notEqual(edges[0].row.since, edges[1].row.since);
  assert.equal(traceWait([edges[1]]).size, 1);
  assert.equal(waitGraph(rows, (r) => r.fromId === a.actorId).edges.length, 1);
  // Review started later but did not change the original wait, even on a tied clock.
  data.events.forEach((e) => { e.createdAt = data.events[0].createdAt; });
  assert.deepEqual([...buildWaits(data).latestByMember.keys()], [b.actorId, a.actorId]);
});

test('a waiting lead has a separate path to the blocked worker and their actual prerequisite', (t) => {
  const { call, snapshot, pack, leadId } = fixture(t);
  const source = pack('小余'), delivery = pack('小宋', [source.packId]);
  call('startPack', source);
  const data = timed(snapshot);
  const waits = buildWaits(data);
  const { entries, links } = memberWaits(data, waits, (m) => [leadId, delivery.actorId].includes(m.id));
  assert.equal(links.length, 2);
  const lead = entries.get(leadId).row, worker = entries.get(delivery.actorId).row;
  assert.equal(lead.kind, 'department');
  assert.equal(lead.fromId, leadId);
  assert.equal(lead.p.id, delivery.packId);
  assert.equal(lead.since, undefined);
  assert.equal(worker.toId, source.actorId);
  assert.equal(worker.kind, 'dependency');
  assert.ok(Number.isFinite(worker.since));
  assert.deepEqual(waits.active, [worker]);
  const { nodes, edges } = waitGraph(links, (r) => r.fromId === leadId);
  assert.equal(nodes.length, 3);
  const first = edges.find((e) => e.row === lead), second = edges.find((e) => e.row === worker);
  assert.equal(first.to, second.from);
  assert.equal(second.to.task.id, source.packId);
  assert.deepEqual([...traceWait([first])], [first, second]);
});

test('project and department leads each keep their latest delivery and a missing task stays visible', (t) => {
  const { pack, snapshot, leadId, reviewerId } = fixture(t);
  const source = pack('素材'), a = pack('场景', [source.packId]), b = pack('动作', [source.packId]);
  const data = timed(snapshot);
  const ids = [leadId, data.project.leadId, reviewerId, a.actorId, b.actorId];
  const { entries, links } = memberWaits(data, buildWaits(data), (m) => ids.includes(m.id));
  const graph = waitGraph(links);
  assert.deepEqual(graph.edges.map((e) => e.row.fromId).sort(), ids.sort());
  for (const id of [leadId, data.project.leadId]) {
    const link = entries.get(id).row;
    assert.equal(link.p.id, b.packId);
    assert.equal(link.since, undefined);
    assert.equal(graph.edges.find((e) => e.row === link).to.task.id, b.packId);
  }
  const unknown = entries.get(reviewerId).row;
  assert.equal(unknown.kind, 'unlinked');
  assert.equal(unknown.p, undefined);
  assert.equal(unknown.since, undefined);
  assert.equal(new Set(graph.nodes.map((n) => n.key)).size, graph.nodes.length);
});

test('a waiting reviewer continues only the matching submission, with no reverse wait', (t) => {
  const { call, snapshot, pack, submit, reviewerId } = fixture(t);
  const first = pack('场景'), next = pack('动作');
  for (const task of [first, next]) {
    call('startPack', task);
    submit(task);
  }
  const data = timed(snapshot);
  const { links } = memberWaits(data, buildWaits(data), (m) => [first.actorId, next.actorId, reviewerId].includes(m.id));
  const { edges, nodes } = waitGraph([...links].reverse());
  const edge = (id) => edges.find((e) => e.row.fromId === id);
  const action = edge(reviewerId);
  assert.equal(action.row.kind, 'reviewer');
  assert.equal(action.row.p.id, next.packId);
  assert.equal(action.from, edge(next.actorId).to);
  assert.equal(action.from, edge(first.actorId).to);
  assert.equal(nodes.some((n) => n.loop), false);
  assert.equal(traceWait([edge(first.actorId)]).size, 1);
  assert.equal(traceWait([edge(next.actorId)]).size, 2);
  assert.equal(traceWait([action]).size, 2);
});

test('unblocked work still connects waiting people to a single delivery without inventing blockers', (t) => {
  const { call, snapshot, pack, leadId } = fixture(t);
  const task = pack('美术');
  const data = timed(snapshot);
  const waits = buildWaits(data);
  assert.equal(waits.active.length, 0);
  assert.equal(waits.byTask.size, 0);
  const { links, entries } = memberWaits(data, waits, (m) => m.status === 'waiting');
  assert.deepEqual(links.map((r) => r.kind), ['assigned', 'department', 'project']);
  assert.ok(links.every((r) => r.context && r.toId === undefined));
  assert.equal(entries.get(task.actorId).row.since, Date.parse(data.events[0].createdAt));
  assert.equal(entries.get(leadId).row.since, undefined);
  assert.equal(entries.get(data.project.leadId).row.since, undefined);
  const graph = waitGraph(links);
  assert.equal(graph.nodes.length, 4);
  assert.equal(graph.nodes.find((n) => n.task).incoming.length, 3);
  call('startPack', task);
  const next = snapshot();
  const current = memberWaits(next, buildWaits(next), (m) => m.id === leadId);
  assert.deepEqual(current.links.map((r) => r.fromId), [leadId]);
  assert.equal(current.links[0].p.assigneeId, task.actorId);
  assert.equal(current.links[0].p.status, 'working');
});

test('resume a phase from its checkpoint, keep the clock across edits and prefer a real blocker', (t) => {
  const { call, snapshot, pack, leadId, reviewerId } = fixture(t);
  const old = pack('整合');
  const projectId = snapshot().project.id;
  const created = call('createPack', { projectId, actorId: leadId, assigneeId: old.actorId, reviewerId,
    phases: ['development', 'build'], title: '打包' });
  const task = { actorId: old.actorId, packId: created.id };
  const started = call('startPack', task);
  call('progressPack', { ...task, progress: 52, expectedUpdatedAt: started.updatedAt, nextPhase: 'build' });
  call('updatePack', { actorId: leadId, packId: created.id, title: '打包新版' });
  const own = (data) => memberWaits(data, buildWaits(data), (m) => m.id === task.actorId).links;
  const data = timed(snapshot);
  const [row] = own(data);
  assert.equal(own(data).length, 1);
  assert.equal(row.kind, 'assigned');
  assert.equal(row.p.id, created.id);
  assert.equal(row.since, Date.parse(data.events[1].createdAt));
  assert.equal(row.approximate, false);
  const other = pack('素材');
  call('updatePack', { actorId: leadId, packId: old.packId, dependsOn: [other.packId] });
  assert.deepEqual(own(snapshot()).map((r) => r.kind), ['dependency']);
  call('startPack', task);
  assert.equal(memberWaits(snapshot(), buildWaits(snapshot()), (m) => m.status === 'waiting').entries.has(task.actorId), false);
});

test('a released prerequisite and a returned review each start a new pending interval', (t) => {
  const { call, snapshot, pack, submit, decide } = fixture(t);
  const a = pack('素材'), b = pack('集成', [a.packId]);
  call('startPack', a);
  submit(a);
  decide(a, true);
  for (const phase of ['todo', 'rework']) {
    const data = timed(snapshot);
    const waits = buildWaits(data);
    const { links } = memberWaits(data, waits, (m) => m.id === b.actorId);
    assert.equal(waits.active.length, 0);
    assert.equal(links[0].p.status, phase);
    assert.equal(links[0].since, Date.parse(data.events[0].createdAt));
    if (phase === 'todo') {
      call('startPack', b);
      submit(b);
      decide(b, false);
    }
  }
});

test('track each predecessor from when it was added, through edits, removal and acceptance', (t) => {
  const { call, pack, leadId, snapshot, submit, decide } = fixture(t);
  const a = pack('一'), b = pack('二'), c = pack('三', [a.packId]);
  const edit = (fields) => call('updatePack', { packId: c.packId, actorId: leadId, ...fields });
  edit({ dependsOn: [a.packId, b.packId] });
  edit({ title: '原任务改名' });
  const w = buildWaits(timed(snapshot));
  assert.deepEqual(w.active.map((r) => r.toId), [b.actorId, a.actorId]);
  assert.equal(w.active[0].since - w.active[1].since, 10000);
  assert.equal(w.byTask.size, 1);
  edit({ dependsOn: [a.packId] });
  call('startPack', a);
  submit(a);
  assert.equal(buildWaits(snapshot()).byTask.get(c.packId).length, 1);
  decide(a, true);
  const finished = buildWaits(timed(snapshot));
  assert.equal(finished.active.length, 0);
  assert.deepEqual(finished.history.filter((r) => r.p.id === c.packId).map((r) => r.outcome),
    ['前置任务已验收', '已移除依赖']);
  pack('四', [a.packId]);
  assert.equal(buildWaits(timed(snapshot)).history.length, finished.history.length);
});

test('record actual stalls and scope requests without guessing the person or duplicating reports', (t) => {
  const { db, call, pack, leadId, snapshot } = fixture(t);
  const a = pack('一'), b = pack('二');
  const block = (args) => invoke(db, 'blockPack', { ...a, reason: '等素材核对', ...args });
  call('startPack', a);
  assert.throws(() => block({ waitingForMemberId: a.actorId }), /自己/);
  const other = call('createProject', { name: '另一项目' });
  assert.throws(() => block({ waitingForMemberId: other.leadId }), /不属于/);
  assert.throws(() => block({ needsClarification: true, waitingForMemberId: b.actorId }), /自动/);
  block({ waitingForMemberId: b.actorId });
  assert.equal(buildWaits(snapshot()).active[0].toId, b.actorId);
  assert.equal(snapshot().reports.length, 0);
  call('startPack', a);
  block({});
  assert.equal(buildWaits(snapshot()).active[0].toId, undefined);
  call('startPack', a);
  block({ needsClarification: true });
  const w = buildWaits(timed(snapshot));
  assert.equal(w.active.length, 1);
  assert.equal(w.active[0].kind, 'scope');
  assert.equal(w.active[0].toId, leadId);
  assert.equal(snapshot().reports.length, 1);
  call('updatePack', { actorId: leadId, packId: a.packId, writeScope: '素材', readOnlyScope: '原图' });
  const resolved = buildWaits(timed(snapshot));
  assert.equal(resolved.active.length, 0);
  assert.deepEqual(resolved.history.map((r) => r.kind), ['scope', 'blocked', 'blocked']);
});

test('separate evidence delivery, queue time, review work, pauses, and resubmissions', (t) => {
  const { call, pack, reviewerId, snapshot, submit, review, decide } = fixture(t);
  const a = pack('一'), source = pack('二');
  call('startPack', a);
  assert.throws(() => submit(a, { evidencePackId: a.packId }), /另一项任务/);
  submit(a, { evidencePackId: source.packId });
  const waiting = () => buildWaits(timed(snapshot)).byTask.get(a.packId)?.[0];
  assert.equal(waiting().kind, 'evidence');
  assert.equal(waiting().toId, source.actorId);
  call('startPack', source);
  submit(source);
  assert.equal(waiting().kind, 'review');
  assert.equal(waiting().toId, reviewerId);
  const { id: activityId } = review(a);
  const checking = waiting();
  assert.equal(checking.kind, 'result');
  assert.equal(checking.reviewStartedAt - checking.since, 10000);
  call('updateMember', { actorId: reviewerId, memberId: reviewerId, activity: 'pause', activityId });
  assert.equal(waiting().kind, 'review');
  review(a);
  const resumed = waiting();
  assert.equal(resumed.reviewStartedAt - resumed.since, 10000);
  decide(a, false);
  assert.equal(waiting(), undefined);
  call('startPack', a);
  submit(a, { evidencePackId: source.packId });
  assert.equal(waiting().kind, 'review');
  assert.equal(waiting().revision, 2);
  const latest = review(a, 2);
  const data = snapshot();
  delete data.packs.find((p) => p.id === a.packId).reviewing;
  const expired = Date.parse(latest.expiresAt);
  assert.equal(buildWaits(data, expired + 1000).byTask.get(a.packId)[0].since, expired);
  decide(a, true, 2);
  assert.equal(waiting(), undefined);
  const rows = buildWaits(timed(snapshot)).history.filter((r) => r.p.id === a.packId);
  assert.deepEqual(rows.map((r) => [r.kind, r.revision, r.until - r.since]),
    [['review', 2, 10000], ['review', 1, 10000], ['review', 1, 10000], ['evidence', 1, 20000]]);
});

test('a hint never prevents an early review and same-millisecond submissions respect event order', (t) => {
  const { call, pack, snapshot, submit, review } = fixture(t);
  const source = pack('甲'), b = pack('乙');
  call('startPack', source);
  submit(source);
  call('reviewPack', { packId: source.packId, accept: false, feedback: '补录' });
  call('startPack', b);
  submit(b, { evidencePackId: source.packId });
  const data = snapshot();
  for (const e of data.events) e.createdAt = data.events[0].createdAt;
  assert.equal(buildWaits(data).active[0].kind, 'evidence');
  review(b);
  const w = buildWaits(timed(snapshot));
  assert.equal(w.active.length, 1);
  assert.equal(w.active[0].kind, 'result');
  assert.equal(w.active[0].since, w.active[0].reviewStartedAt);
  assert.equal(w.history[0].kind, 'evidence');
  assert.equal(w.history[0].outcome, '已开始验收');
});

test('one handoff stays visible across queue, review and progress until the verdict', (t) => {
  const { call, pack, reviewerId, snapshot, submit, review, decide } = fixture(t);
  const a = pack('甲');
  call('startPack', a);
  submit(a);
  const queued = buildWaits(snapshot()).active[0];
  const { id: activityId } = review(a);
  call('updateMember', { actorId: reviewerId, memberId: reviewerId, activity: 'progress', activityId, note: '核对旧版' });
  const data = snapshot();
  const active = buildWaits(data).active;
  assert.deepEqual(active.map((r) => [r.kind, r.fromId, r.toId, r.key]),
    [['result', a.actorId, reviewerId, queued.key]]);
  const entered = Date.now() - 90000;
  const timeline = data.events.filter((e) => e.packId === a.packId).reverse();
  timeline.forEach((event, i) => { event.createdAt = new Date(entered + [-2000, -1000, 0, 24095, 56060][i]).toISOString(); });
  for (const legacy of [false, true]) {
    if (legacy) for (const e of timeline) delete e.waitInfo;
    const { active, byTask } = buildWaits(data);
    assert.equal(active.length, 1);
    assert.equal(byTask.get(a.packId)[0].since, entered);
    assert.equal(active[0].reviewStartedAt, entered + 24095);
    assert.equal(waitDuration(active[0].reviewStartedAt - active[0].since), '24秒');
  }
  data.events = [];
  const fallback = buildWaits(data).active[0];
  assert.equal(fallback.approximate, true);
  assert.equal(fallback.since, Date.parse(data.members.find((m) => m.id === reviewerId).activity.startedAt));
  decide(a, true);
  assert.equal(buildWaits(snapshot()).active.length, 0);
});

test('old snapshots use system events only, label uncertain starts and exclude checking time from queue', (t) => {
  const { call, pack, snapshot, submit, review, decide, leadId } = fixture(t);
  const a = pack('甲'), b = pack('乙', [a.packId]);
  call('updatePack', { packId: b.packId, actorId: leadId, title: '修改过的任务' });
  call('startPack', a);
  call('progressPack', { ...a, progress: 10, note: '核对「测试」受阻 · 这只是进度说明。' });
  submit(a);
  review(a);
  decide(a, true);
  const old = timed(snapshot);
  for (const e of old.events) delete e.waitInfo;
  const w = buildWaits(old);
  assert.equal(w.active.length, 0);
  assert.equal(w.history.length, 2);
  const [link, queue] = w.history;
  assert.equal(link.approximate, true);
  assert.equal(link.until - link.since, 50000);
  assert.equal(queue.until - queue.since, 10000);
  assert.equal(queue.outcome, '已开始验收');
  assert.equal(waitDuration(963359), '16分03秒');
  assert.equal(waitDuration(150), '不足1秒');
  assert.equal(waitDuration(90060000), '1天1小时1分');
  assert.equal(waitDuration(90063000, true), '1天1小时1分03秒');
  assert.equal(waitDuration(NaN), '时间未知');
});
