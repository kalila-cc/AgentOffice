'use strict';

const { createHash } = require('node:crypto');
const tag = (value) => createHash('sha256').update(JSON.stringify(value)).digest('base64url').slice(0, 16);
const brief = (s, n = 120) => (s.length <= n ? s : s.slice(0, n - 1) + '…');
const page = (rows, n) => ({ total: rows.length, items: rows.slice(0, n) });
const priority = { urgent: 0, important: 1, normal: 2 };

// A view is a relevance filter, not an authentication boundary. Department and
// worker queries never expand to the project when the supplied IDs are wrong.
function select(raw, { memberId, departmentId }) {
  const person = raw.members.find((m) => m.id === memberId);
  if (memberId && !person) throw Error('成员不属于该项目，请核对 memberId');
  if (person?.departmentId && departmentId && person.departmentId !== departmentId) {
    throw Error('成员与查询部门不匹配，请核对查询范围后重新调用 status');
  }
  const depId = departmentId || person?.departmentId;
  const dept = raw.departments.find((d) => d.id === depId);
  if (depId && !dept) throw Error('部门不属于该项目，请核对 departmentId');
  const type = person?.kind === 'worker' ? 'personal' : dept ? 'department' : 'project';
  const staff = raw.members.filter((m) =>
    type === 'personal' ? m.id === memberId : !dept || m.departmentId === dept.id,
  );
  const staffIds = new Set(staff.map((m) => m.id));
  const own = raw.packs.filter((p) => staffIds.has(p.assigneeId));
  const related = new Set(
    raw.packs.filter((p) => staffIds.has(p.assigneeId) || staffIds.has(p.reviewerId)).map((p) => p.id),
  );
  const deps = new Set(own.flatMap((p) => p.dependsOn).filter((id) => !related.has(id)));
  const recipient = type === 'personal' ? person.id : dept?.leadId || raw.project.leadId;
  const scope = {
    type,
    projectId: raw.project.id,
    departmentId: dept?.id,
    memberId,
    recipient,
    name: type === 'personal' ? person.name : dept?.name || raw.project.name,
  };
  return { scope, staff, staffIds, own, related, deps };
}

function packSummary(p) {
  return {
    id: p.id,
    title: brief(p.title, 72),
    assigneeId: p.assigneeId,
    workload: p.workload,
    status: p.status,
    progress: p.progress,
    ...(p.feedback && ['blocked', 'rework'].includes(p.status) ? { feedback: brief(p.feedback) } : {}),
  };
}

function buildStatus(raw, view, limit) {
  const { scope, staff, staffIds, own, related } = view;
  const { project, limits } = raw;
  const active = raw.members.filter((m) => m.status === 'working').length;
  const capacity = {
    active,
    max: project.maxActive,
    available: Math.max(0, project.maxActive - active),
    heavy: {
      active: limits.activeHeavy,
      max: limits.maxHeavy,
      available: Math.max(0, limits.maxHeavy - limits.activeHeavy),
      mode: limits.mode,
      ceiling: limits.ceiling,
      reason: limits.reason || '',
      ...(limits.cooldownMs ? { cooldownMs: limits.cooldownMs } : {}),
    },
  };
  const allPacks = new Map(raw.packs.map((p) => [p.id, p]));
  const byStatus = { todo: 0, working: 0, blocked: 0, review: 0, rework: 0, done: 0 };
  const workByMember = new Map();
  const busy = new Set();
  for (const p of own) {
    byStatus[p.status]++;
    if (p.status === 'working') busy.add(p.assigneeId);
    if (p.status !== 'done') workByMember.set(p.assigneeId, 1 + (workByMember.get(p.assigneeId) || 0));
  }
  const progress = {
    total: own.length,
    accepted: byStatus.done,
    acceptedPct: own.length ? Math.floor((100 * byStatus.done) / own.length) : null,
    byStatus,
  };
  const members = staff.map((m) => ({
    id: m.id,
    name: brief(m.name, 36),
    role: brief(m.role, 36),
    kind: m.kind,
    hasSession: Boolean(m.sessionId),
    departmentId: m.departmentId,
    status: m.status,
    open: workByMember.get(m.id) || 0,
  }));
  const groups = new Map();
  for (const m of staff) {
    const key = JSON.stringify([m.departmentId, m.role]);
    if (!groups.has(key))
      groups.set(key, {
        departmentId: m.departmentId,
        role: brief(m.role, 36),
        total: 0,
        working: 0,
        open: 0,
        free: 0,
        freeIds: [],
      });
    const row = groups.get(key);
    row.total++;
    row.open += workByMember.get(m.id) || 0;
    if (m.status === 'working') row.working++;
    if (m.kind === 'worker' && !workByMember.has(m.id) && (m.status === 'idle' || m.status === 'sleeping')) {
      row.free++;
      if (row.freeIds.length < limit) row.freeIds.push(m.id);
    }
  }
  const byId = new Map(staff.map((m) => [m.id, m]));
  const departments = new Map();
  if (scope.type !== 'personal') {
    for (const d of raw.departments) {
      if (!staffIds.has(d.leadId)) continue;
      departments.set(d.id, {
        id: d.id,
        name: brief(d.name, 36),
        leadId: d.leadId,
        workers: 0,
        unbound: 0,
        leadOpen: workByMember.get(d.leadId) || 0,
      });
    }
    for (const m of staff) {
      const d = departments.get(m.departmentId);
      if (!d) continue;
      if (m.kind === 'worker') d.workers++;
      if (!m.sessionId) d.unbound++;
    }
  }
  const working = [],
    needsDelegation = [],
    blocked = [],
    unmet = [],
    ready = [],
    held = [];
  for (const p of own) {
    if (p.status === 'done' || p.status === 'review') continue;
    const row = packSummary(p);
    const legacy = byId.get(p.assigneeId).kind !== 'worker';
    if (legacy) {
      needsDelegation.push({
        ...row,
        next:
          p.status === 'working'
            ? '原负责人安全停手，用 blockPack 记录交接并释放名额，再用 updatePack 移交给一线成员。'
            : '用 updatePack 将原任务移交给一线成员，保留已有成果和修改要求。',
      });
    }
    if (p.status === 'working') {
      working.push(row);
      continue;
    }
    const missing = p.dependsOn.filter((id) => allPacks.get(id)?.status !== 'done');
    if (missing.length)
      unmet.push({
        ...row,
        needs: page(
          missing.map((id) => ({
            id,
            status: allPacks.get(id)?.status || 'missing',
          })),
          limit,
        ),
      });
    if (p.status === 'blocked') {
      blocked.push(row);
      continue;
    }
    if (legacy) continue;
    if (missing.length) continue;
    let reason;
    if (project.archived) reason = '项目已归档';
    else if (busy.has(p.assigneeId)) reason = '成员正在执行其他任务';
    else if (!capacity.available && byId.get(p.assigneeId)?.status !== 'working')
      reason = '已达到项目同时工作人数上限';
    else if (p.workload === 'heavy' && !capacity.heavy.available)
      reason = capacity.heavy.reason || '高负载任务已达上限';
    if (reason) held.push({ ...row, reason });
    else ready.push(row);
  }
  // "ready" is a per-task check. "dispatch" is one feasible batch, not a
  // reservation. Starting a heavy task immediately opens an observation window.
  const dispatch = [];
  const chosen = new Set();
  let heavy = false;
  const candidates = ready.toSorted(
    (a, b) =>
      Number(!!byId.get(b.assigneeId).sessionId) - Number(!!byId.get(a.assigneeId).sessionId) ||
      Number(b.status === 'rework') - Number(a.status === 'rework'),
  );
  for (const row of candidates) {
    if (dispatch.length >= Math.min(limit, capacity.available)) break;
    const m = byId.get(row.assigneeId);
    if (chosen.has(m.id) || m.status === 'working' || (heavy && row.workload === 'heavy')) continue;
    chosen.add(m.id);
    if (row.workload === 'heavy') heavy = true;
    dispatch.push({
      packId: row.id,
      memberId: m.id,
      memberStatus: m.status,
      ...(row.status === 'rework' ? { reason: 'rework' } : {}),
      hasSession: Boolean(m.sessionId),
      workload: row.workload,
    });
  }
  const review = raw.packs
    .filter((p) => p.status === 'review' && related.has(p.id))
    .map((p) => ({
      ...packSummary(p),
      reviewerId: p.reviewerId,
      revision: p.revision,
      forScope: staffIds.has(p.reviewerId),
    }))
    .sort((a, b) => Number(b.forScope) - Number(a.forScope));
  const unread = raw.reports
    .filter((r) => r.toId === scope.recipient && !r.read)
    .sort((a, b) => priority[a.level] - priority[b.level]);
  const reports = {
    total: unread.length,
    urgent: unread.filter((r) => r.level === 'urgent').length,
    items: unread
      .slice(0, limit)
      .map((r) => ({ id: r.id, fromId: r.fromId, level: r.level, text: brief(r.text), createdAt: r.createdAt })),
  };
  return {
    scope,
    archived: project.archived,
    progress,
    capacity,
    working: page(working, limit),
    blocked: page(blocked, limit),
    unmet: page(unmet, limit),
    review: {
      ...page(review, limit),
      ...(review.some((r) => r.forScope)
        ? {
            onFailure:
              '仅指定验收人用 reviewPack 退回原任务，写明问题和复验标准。一线原执行人返工，旧管理者任务先移交一线，不代修。',
          }
        : {}),
    },
    ready: page(ready, limit),
    ...(scope.type !== 'personal'
      ? {
          delegation: {
            rule: '仅一线成员可执行。项目负责人和部门主管只查阅、调度、运行现有检查和验收，禁止改源码、测试、配置或素材。',
            onIssue:
              '查重后交主管下派。待验收退回原一线成员，进行中补充给原会话，已验收后的新缺陷、公共模块和集成问题也交一线。详见 guide 的 review 章节。',
            ...(needsDelegation.length ? { needsDelegation: page(needsDelegation, limit) } : {}),
          },
        }
      : {}),
    dispatch,
    held: page(held, limit),
    reports,
    roles: page([...groups.values()], limit),
    ...(scope.type !== 'personal' ? { departments: page([...departments.values()], limit) } : {}),
    members: page(members, limit),
  };
}

// Events are newest-first by SQLite insertion order, independent of wall time.
// A UUID identifies an exact position even if several writes share a timestamp.
// Include a non-secret scope tag to detect accidental reuse across filters.
function decisionView(store, args) {
  const raw = store.call('snapshot', { projectId: args.projectId, includeLimits: true, contextIndex: true });
  const view = select(raw, args);
  const { scope, staffIds, related, deps } = view;
  const signature = tag([scope.type, scope.projectId, scope.departmentId, scope.memberId]);
  const shape = scope.type === 'project' ? 'all' : tag([[...staffIds], [...related], [...deps]]);
  // The shared heavy limit can recover with no new event in this project.
  // A single flag in the opaque cursor lets the next natural wake detect it.
  const heavyHeld =
    raw.limits.activeHeavy >= raw.limits.maxHeavy &&
    view.own.some(
      (p) =>
        p.workload === 'heavy' &&
        ['todo', 'rework'].includes(p.status) &&
        view.staff.some((m) => m.id === p.assigneeId && m.kind === 'worker'),
    );
  // A worker receives project-wide notes and notes for the worker's own department
  // even if no task or report addressed to that worker has changed.
  const notes = (raw.context || []).filter(
    (n) => !scope.departmentId || !n.departmentId || n.departmentId === scope.departmentId,
  );
  const revision = notes[0]?.revision || 0;
  const marker = shape + (revision ? '~c' + revision : '') + (heavyHeld ? '~held' : '');
  const cursorFor = (id) => ['v1', signature, marker, id || 'start'].join('.');
  const newest = raw.events[0]?.id;
  if (!args.cursor) {
    const limit = args.limit ?? 8;
    const index = notes
      .filter((n) => !n.archived)
      .map(({ id, title, version, departmentId }) => ({ id, title, version, departmentId }));
    return {
      ...buildStatus(raw, view, limit),
      context: { revision, ...page(index, limit) },
      cursor: cursorFor(newest),
    };
  }
  const [version, filter, previous, after, ...extra] = args.cursor.split('.');
  if (extra.length || !previous || !after || version !== 'v1' || signature !== filter) {
    throw Error('游标无效或查询范围已改变，请重新调用 status');
  }
  const end = after === 'start' ? raw.events.length : raw.events.findIndex((e) => e.id === after);
  if (end < 0) throw Error('游标对应的事件已不可用，请重新调用 status');
  const limit = args.limit ?? 20;
  const result = { events: [], cursor: cursorFor(newest) };
  // Reassignment or a transfer can move past events out of scope. Signal
  // that a fresh snapshot is needed even when there is no visible new event.
  const [prevShape, seq] = previous.replace(/~held$/, '').split('~c');
  const since = Number(seq || 0);
  if (!Number.isSafeInteger(since) || since < 0 || since > revision)
    throw Error('上下文游标无效，请重新调用 status');
  if (since !== revision) result.context = { since, revision };
  if (shape !== prevShape) result.refresh = '团队、任务或依赖关系有变化，请重新调用 status';
  else if (
    previous.endsWith('~held') &&
    !heavyHeld &&
    buildStatus(raw, view, view.own.length).ready.items.some((p) => p.workload === 'heavy')
  )
    result.refresh = '高负载任务恢复可申请状态，请用 status 核对 dispatch 后再调度';
  for (let i = end - 1; i >= 0; i--) {
    const e = raw.events[i];
    const linked = e.packId && deps.has(e.packId);
    if (scope.type !== 'project' && !(e.packId ? related.has(e.packId) || linked : staffIds.has(e.memberId)))
      continue;
    if (result.events.length === limit) {
      result.hasMore = true;
      result.cursor = cursorFor(result.events.at(-1).id);
      break;
    }
    // Never echo a different department's deliverable or full submission.
    const summary = linked ? '其他成员负责的前置任务有更新' : brief(e.text, 128);
    result.events.push({
      id: e.id,
      at: e.createdAt,
      packId: e.packId || undefined,
      memberId: linked ? undefined : e.memberId,
      text: summary,
    });
  }
  return result;
}
module.exports = { decisionView };
