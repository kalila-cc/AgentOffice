'use strict';

const { createHash } = require('node:crypto');
const { projectCapacity, phaseSummary, phaseHold, quietPhase, usesSlot } = require('../core/store.cjs');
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
    ...phaseSummary(p),
    status: p.status,
    progress: p.progress,
    ...(p.feedback && ['blocked', 'rework'].includes(p.status) ? { feedback: brief(p.feedback) } : {}),
  };
}

// Infer only to prompt a review of unclassified teams. A name is not a staffing decision.
function staffingPlan({ project, departments, members }) {
  const inferred = (d) => !d.discipline || d.discipline === 'auto';
  const developing = /研发|软件开发|程序开发|前端|后端|客户端开发|服务端开发|程序员|开发工程师|^开发[组部]?$|\b(?:engineering|development|developer)\b/i;
  const candidates = {
    quality: /质量|质保|测试|\b(?:qa|testing|quality)\b/i,
    architecture: /架构|\barchitecture\b/i,
    art: /美术|原画|插画|视觉设计|\b(?:art|artists?|illustration)\b/i,
  };
  const byId = new Map(departments.map((d) => [d.id, d]));
  const development = project.hasDevelopment ?? (
    departments.some((d) => d.discipline === 'development' || (inferred(d) && developing.test(d.name))) ||
    members.some((m) => {
      const d = byId.get(m.departmentId);
      return d && inferred(d) && m.kind === 'worker' && developing.test(m.role);
    })
  );

  // Use the full roster even if the caller requested a single row per page.
  const teams = new Map();
  for (const d of departments) {
    // Earlier guides used "other" for art. Suggest confirming an existing
    // team before creating one, without changing its tag or members.
    const legacyArt = d.discipline === 'other' && candidates.art.test(d.name);
    const kind = legacyArt ? 'art' : inferred(d)
      ? Object.keys(candidates).find((k) => candidates[k].test(d.name))
      : d.discipline;
    if (Object.hasOwn(candidates, kind))
      teams.set(d.id, { kind, confirmed: d.discipline === kind, departmentId: d.id, workers: 0, unbound: 0 });
  }
  for (const m of members) {
    const team = teams.get(m.departmentId);
    if (!team) continue;
    if (m.kind === 'worker') team.workers++;
    if (!m.sessionId) team.unbound++;
  }
  function coverage(kind) {
    const team = [...teams.values()]
      .filter((t) => t.kind === kind)
      .sort(
        (a, b) =>
          Number(b.confirmed) - Number(a.confirmed) ||
          Number(!!b.workers) - Number(!!a.workers) ||
          a.unbound - b.unbound,
      )[0];
    if (!team) return { state: 'missing' };
    const { confirmed, departmentId, workers, unbound } = team;
    const state = !confirmed ? 'confirm' : !workers ? 'noWorkers' : unbound ? 'unbound' : 'staffed';
    return { state, departmentId, workers, unbound };
  }
  const result = {};
  if (development) {
    result.engineering = {
      source: project.hasDevelopment ? 'declared' : 'inferred',
      quality: coverage('quality'),
      architecture: coverage('architecture'),
      guide: 'engineering',
    };
  }
  if (project.hasArt !== false) {
    const art = coverage('art');
    if (project.hasArt || art.departmentId || members.some((m) => m.kind === 'worker' && candidates.art.test(m.role))) {
      result.art = {
        ...art, source: project.hasArt ? 'declared' : 'inferred',
        recommended: true, effort: 'high', guide: 'project',
      };
    }
  }
  return result;
}

function buildStatus(raw, view, limit) {
  const { scope, staff, staffIds, own, related } = view;
  const { project, limits } = raw;
  const active = raw.members.filter(usesSlot).length;
  const capacity = {
    ...projectCapacity(project, active, limits),
    ...(limits.window && {
      sampling: {
        ...limits.window,
        cpuPct: limits.cpuPct,
        freeGB: limits.freeGB,
        gpuPct: limits.gpu?.busy ?? null,
        gpuFreeGB: limits.gpu?.free ?? null,
      },
    }),
    heavy: {
      active: limits.activeHeavy,
      max: limits.maxHeavy,
      available: Math.max(0, limits.maxHeavy - limits.activeHeavy),
      mode: limits.mode,
      ceiling: limits.ceiling,
      reason: limits.reason || '',
      ...(limits.benchmarkActive && { benchmarkActive: true }),
      ...(limits.thresholds && { intervalMs: limits.thresholds.heavyIntervalMs }),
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
    effort: m.effort,
    hasSession: Boolean(m.sessionId),
    departmentId: m.departmentId,
    status: m.status,
    ...(m.activity && { activity: m.activity, registeredStatus: m.registeredStatus }),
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
  const checkEffort = [];
  if (scope.type !== 'personal') {
    for (const d of raw.departments) {
      if (!staffIds.has(d.leadId)) continue;
      departments.set(d.id, {
        id: d.id,
        name: brief(d.name, 36),
        ...(d.discipline && d.discipline !== 'auto' ? { discipline: d.discipline } : {}),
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
      // Only a declared development team qualifies. Never infer a member's
      // workload or change an explicit choice based on a job title.
      if (d.discipline === 'development' && m.kind === 'worker' && m.effort !== 'xhigh') {
        checkEffort.push({ memberId: m.id, name: brief(m.name, 36), effort: m.effort });
      }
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
      if (p.scopeRequestId) {
        row.scopeRequestId = p.scopeRequestId;
        row.updatedAt = p.updatedAt;
        row.next = scope.type === 'personal'
          ? '已向直属主管提交范围问题。等确认，不重复发问、不轮询。'
          : scope.type === 'project'
            ? '直属主管先确认范围，超出权限再由项目负责人协调。'
            : '请核对原任务和授权，用 updatePack 同时明确 writeScope 和 readOnlyScope。只标为已读不能恢复任务。';
      }
      blocked.push(row);
      continue;
    }
    if (legacy) continue;
    if (missing.length) continue;
    let reason;
    if (project.archived) reason = '项目已归档';
    else if (byId.get(p.assigneeId)?.activity) reason = '成员已登记其他工作，请勿重复派工';
    else if (busy.has(p.assigneeId)) reason = '成员正在执行其他任务';
    else if (!capacity.available && byId.get(p.assigneeId)?.status !== 'working') reason = capacity.reason;
    else if (phaseHold(p, limits)) reason = phaseHold(p, limits);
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
  let benchmark = false, noisy = false;
  const candidates = ready.toSorted(
    (a, b) =>
      Number(!!byId.get(b.assigneeId).sessionId) - Number(!!byId.get(a.assigneeId).sessionId) ||
      Number(b.status === 'rework') - Number(a.status === 'rework') ||
      Number(!!b.resumePhase) - Number(!!a.resumePhase),
  );
  for (const row of candidates) {
    if (dispatch.length >= Math.min(limit, capacity.available)) break;
    const m = byId.get(row.assigneeId);
    if (chosen.has(m.id) || m.status === 'working' || (heavy && row.workload === 'heavy')) continue;
    if ((benchmark && !quietPhase(row.phase)) || (noisy && row.phase === 'benchmark')) continue;
    if (row.phase === 'benchmark') benchmark = true;
    if (!quietPhase(row.phase)) noisy = true;
    chosen.add(m.id);
    if (row.workload === 'heavy') heavy = true;
    const task = allPacks.get(row.id);
    dispatch.push({
      packId: row.id,
      memberId: m.id,
      ...(task.writeScope ? { writeScope: task.writeScope, readOnlyScope: task.readOnlyScope } : { needsScopeCheck: true }),
      updatedAt: task.updatedAt,
      memberStatus: m.status,
      thinking: m.effort,
      ...(row.status === 'rework' ? { reason: 'rework' } : {}),
      hasSession: Boolean(m.sessionId),
      workload: row.workload,
      ...(row.phase && { phase: row.phase, resumePhase: !!row.resumePhase }),
    });
  }
  const review = raw.packs
    .filter((p) => p.status === 'review' && related.has(p.id))
    .map((p) => ({
      ...packSummary(p),
      reviewerId: p.reviewerId,
      revision: p.revision,
      forScope: staffIds.has(p.reviewerId),
      ...(scope.memberId && { isReviewer: scope.memberId === p.reviewerId }),
      ...(staffIds.has(p.reviewerId) && { thinking: byId.get(p.reviewerId).effort }),
      ...(p.reviewing && { inProgress: true }),
    }))
    .sort((a, b) => Number(!!b.isReviewer) - Number(!!a.isReviewer) || Number(b.forScope) - Number(a.forScope));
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
    activities: page(staff.filter((m) => m.activity).map((m) => m.activity), limit),
    ...(scope.memberId && byId.get(scope.memberId)?.activity
      ? { activityHint: '本人用 updateMember 带 activityId 同步 progress 或 pause。验收提交 reviewPack，协调或整理结束用 finish。' }
      : scope.memberId && scope.type !== 'personal'
        ? { activityHint: '本人实际协调或集中整理汇报时用 updateMember 登记 activity=coordinate 或 report，结束用 finish。' }
        : {}),
    blocked: page(blocked, limit),
    unmet: page(unmet, limit),
    review: {
      ...page(review, limit),
      ...(review.some((r) => r.isReviewer ?? r.forScope)
        ? {
            onStart:
              'forScope 表示范围，只有指定验收人用 updateMember 登记 activity=review，带 packId 和 expectedRevision。inProgress=true 时勿重复登记或派工。reviewPack 自动结束。',
            onFailure:
              '指定验收人用 reviewPack 合并问题退回原任务，不代修。原执行人返工后只复验缺陷与受影响路径，按风险补测。',
          }
        : {}),
    },
    ready: page(ready, limit),
    ...(scope.type === 'personal' && {
      supervisorId: raw.departments.find((d) => d.id === scope.departmentId)?.leadId,
      scopeHint: '范围有歧义先暂停相关操作。原执行人用 blockPack(needsClarification=true) 请直属主管确认，旧客户端的 reason 以“范围待确认 · ”开头。其他问题用 report，不直接询问用户。',
    }),
    ...(scope.type !== 'personal'
      ? {
          delegation: {
            ...(scope.type === 'project' && {
              completion: '本次用户任务全部完成并核对交付后，项目负责人只发一次 report，actorId 和 fromId 均填本人，completed=true。旧工具不支持该字段时用「【任务完成】」开头。进度、等待和单项验收不标完成。',
            }),
            scope: '派工、续办、返工都分列可修改和只读范围，说明适用阶段。旧任务 needsScopeCheck 需核对原授权。先由主管澄清，超出权限再逐级上报。',
            rule: '仅一线成员可执行。项目负责人和部门主管只查阅、调度、运行现有检查和验收，禁止改源码、测试、配置或素材。',
            ...(project.hasDevelopment !== false && raw.departments.some((d) => d.discipline === 'quality') && {
              review: '研发自检核心路径，质量组一人在原任务正式验收与复验。上级只抽看整体体验和交付目标，不另开单或逐项重跑。版本变化、异常或证据不足交质量组补验。',
            }),
            thinking: '创建和继续 Codex 会话时显式传 thinking。开发岗默认 xhigh，美术组默认 high，纯整理用 medium，质量与架构由负责人判断。登记值不代表实际运行档位。',
            ...(checkEffort.length && {
              checkEffort: {
                ...page(checkEffort, limit),
                next: '派工前核对研发部门的岗位。开发岗用 updateMember 将 effort 设为 xhigh，再读 dispatch。保留用户指定档位及纯整理岗，不打断在途工作。',
              },
            }),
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
  const plan = scope.type === 'project' ? staffingPlan(raw) : {};
  const baseShape = scope.type === 'project'
    ? (plan.art ? tag(plan) : plan.engineering ? tag(plan.engineering) : 'all')
    : tag([[...staffIds], [...related], [...deps]]);
  const activities = raw.members.filter((m) => m.activity && (staffIds.has(m.id) || related.has(m.activity.packId)));
  const shape = activities.length ? tag([baseShape, activities.map((m) => m.activity.id)]) : baseShape;
  // Both budgets can recover without a project event. Notify on the next
  // natural wake only if this scope has a newly dispatchable task.
  const projectHeld =
    !projectCapacity(raw.project, raw.members.filter(usesSlot).length, raw.limits)
      .available && view.own.some((p) => ['todo', 'rework'].includes(p.status));
  const heavyHeld =
    raw.limits.activeHeavy >= raw.limits.maxHeavy &&
    view.own.some(
      (p) =>
        p.workload === 'heavy' &&
        ['todo', 'rework'].includes(p.status) &&
        view.staff.some((m) => m.id === p.assigneeId && m.kind === 'worker'),
    );
  const isolated = view.own.some(
    (p) => ['todo', 'rework'].includes(p.status) && phaseHold(p, raw.limits),
  );
  // A worker receives project-wide notes and notes for the worker's own department
  // even if no task or report addressed to that worker has changed.
  const notes = (raw.context || []).filter(
    (n) => !scope.departmentId || !n.departmentId || n.departmentId === scope.departmentId,
  );
  const revision = notes[0]?.revision || 0;
  const marker =
    shape + (revision ? '~c' + revision : '') + (isolated ? '~isolated' : '') +
    (projectHeld ? '~full' : '') + (heavyHeld ? '~held' : '');
  const cursorFor = (id) => ['v1', signature, marker, id || 'start'].join('.');
  const newest = raw.events[0]?.id;
  if (!args.cursor) {
    const limit = args.limit ?? 8;
    const index = notes
      .filter((n) => !n.archived)
      .map(({ id, title, version, departmentId }) => ({ id, title, version, departmentId }));
    return {
      ...buildStatus(raw, view, limit),
      ...plan,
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
  const [prevShape, seq] = previous.replace(/~held$/, '').replace(/~full$/, '').replace(/~isolated$/, '').split('~c');
  const since = Number(seq || 0);
  if (!Number.isSafeInteger(since) || since < 0 || since > revision)
    throw Error('上下文游标无效，请重新调用 status');
  if (since !== revision) result.context = { since, revision };
  if (shape !== prevShape) result.refresh = '团队、任务或依赖关系有变化，请重新调用 status 核对成员工作';
  else if (previous.includes('~isolated') && !isolated && buildStatus(raw, view, view.own.length).dispatch.length)
    result.refresh = '性能测试的隔离条件已变化，请用 status 核对 dispatch';
  else if (
    previous.includes('~full') &&
    !projectHeld &&
    buildStatus(raw, view, view.own.length).dispatch.length
  )
    result.refresh = '项目恢复可用名额，请用 status 核对 dispatch 后再调度';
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
