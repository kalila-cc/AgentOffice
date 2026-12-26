'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { projectCapacity, phaseHold, usesSlot } = require('../core/store.cjs');

const changed = '任务、成员、共享上下文或授权范围已变更，请重新确认。';
function applicableContext(snapshot, member) {
  return (snapshot.context || []).filter(
    (row) => !row.archived && (!row.departmentId || row.departmentId === member.departmentId),
  );
}

// This fingerprint stays in memory. It binds the grant to the actual folder,
// including the directory identity (not just its name), and the execution
// contract. Availability, accepted dependency results and slot counts can vary.
function authorizationStamp(snapshot, packId, cwd) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new Error('请选择项目工作文件夹。');
  let location;
  try {
    const canonical = fs.realpathSync.native(cwd);
    const info = fs.statSync(canonical, { bigint: true });
    if (!info.isDirectory()) throw new Error();
    location = [canonical, String(info.dev), String(info.ino), String(info.birthtimeNs)];
  } catch {
    throw new Error('已授权的工作文件夹无法访问，请重新选择文件夹。');
  }
  const { project, departments, members, packs } = snapshot;
  if (project.archived) throw new Error('项目已归档。');
  const pack = packs.find((p) => p.id === packId);
  if (pack?.phase) throw new Error('分阶段任务需要由原执行人在独立会话中通过 MCP 交接。');
  if (!pack || !['todo', 'blocked', 'rework'].includes(pack.status)) throw new Error('该任务当前不能启动。');
  const identity = (memberId) => {
    if (!memberId) return null;
    const member = members.find((m) => m.id === memberId);
    if (!member) throw new Error('相关成员已不存在。');
    const { status, activity, registeredStatus, ...details } = member;
    return details;
  };
  const member = identity(pack.assigneeId);
  if (!member) throw new Error('请先分配任务。');
  const dependencies = pack.dependsOn.map((id) => {
    const dependency = packs.find((p) => p.id === id);
    if (!dependency) throw new Error('所依赖的任务已不存在，请检查任务设置。');
    const { title, description, criteria, assigneeId, reviewerId, dependsOn, workload } = dependency;
    return { id, title, description, criteria, assigneeId, reviewerId, dependsOn, workload };
  });
  const { maxActive, autoActive, ...scope } = project;
  const department = departments.find((d) => d.id === member.departmentId);
  const reviewer = identity(pack.reviewerId);
  const context = applicableContext(snapshot, member).map(({ id, version }) => [id, version]);
  const content = { location, scope, pack, member, department, reviewer, dependencies, context };
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

function createQueue({ store, runner, onChange = () => {} }) {
  const waiting = new Map();
  const inFlight = new Map();
  let closed = false,
    checking = false;
  const notify = (event) => {
    if (!closed) {
      try {
        onChange(event);
      } catch {
        /* a closing window cannot keep a grant alive */
      }
    }
  };

  function inspect(packId, cwd, prior, cycle) {
    const projectId = prior?.projectId || store.call('getPack', { packId }).projectId;
    const snapshot =
      cycle?.projects.get(projectId) || store.call('snapshot', { projectId, executionOnly: true });
    cycle?.projects.set(projectId, snapshot);
    const stamp = authorizationStamp(snapshot, packId, cwd);
    if (prior && stamp !== prior.stamp) throw new Error(changed);
    const { project, packs, members } = snapshot;
    const pack = packs.find((p) => p.id === packId);
    const memberId = pack.assigneeId;
    runner.checkWorkspace?.(
      cwd,
      members.find((m) => m.id === memberId),
    );

    const busy = new Set(members.filter(usesSlot).map((m) => m.id));
    for (const p of packs) if (p.status === 'working') busy.add(p.assigneeId);
    for (const job of inFlight.values()) if (job.projectId === projectId) busy.add(job.memberId);
    const remaining = pack.dependsOn.filter((id) => !packs.some((p) => p.id === id && p.status === 'done'));
    let reason = '';
    if (remaining.length) reason = '还需等待 ' + remaining.length + ' 项任务通过验收';
    else if (busy.has(memberId)) reason = '执行人正在处理其他任务';
    else {
      const limits = cycle?.limits || store.call('getLimits');
      if (cycle) cycle.limits = limits;
      const budget = projectCapacity(project, busy.size, limits);
      if (phaseHold(pack, limits)) reason = phaseHold(pack, limits);
      if (!budget.available)
        reason =
          !project.autoActive && busy.size >= project.maxActive
            ? '项目工作人数已满，正在等待其他成员完成任务'
            : budget.reason;
      else if (pack.workload === 'heavy' && limits.activeHeavy >= limits.maxHeavy)
        reason = limits.reason || '高负载任务已达上限';
    }
    return { packId, projectId, memberId, workload: pack.workload, title: pack.title, reason, cwd, stamp };
  }

  function start(job) {
    const { packId, title, cwd, stamp } = job;
    // Reserve the grant before a synchronous Store write or UI callback can
    // cause a reentrant tick. Never retry a job that reached execution.
    waiting.delete(packId);
    inFlight.set(packId, job);
    const settle = (message, error) => {
      inFlight.delete(packId);
      notify({ packId, message: '「' + title + '」' + message, error });
      tick();
    };
    let result;
    try {
      result = runner.run(packId, cwd, stamp);
    } catch (err) {
      settle(err.message, true);
      return;
    }
    Promise.resolve(result).then(
      (pack) =>
        pack?.status === 'blocked' ? settle('受阻，请查看任务详情。', true) : settle('已提交验收。', false),
      (err) => {
        if (!closed && err?.code === 'AO_HEAVY_NOT_STARTED') {
          inFlight.delete(packId);
          waiting.set(packId, { ...job, reason: err.waitReason });
          // No immediate tick on resource pressure, even via a UI callback.
          checking = true;
          try {
            notify();
          } finally {
            checking = false;
          }
          return;
        }
        settle(err?.message || '执行失败，请查看任务。', true);
      },
    );
    notify();
  }

  function enqueue(packId, cwd) {
    if (closed) throw new Error('排队功能已关闭，请重新打开应用。');
    if (waiting.has(packId) || inFlight.has(packId))
      throw new Error('这项任务已在排队或执行中，请勿重复提交。');
    const job = inspect(packId, cwd);
    if (!job.reason) {
      start(job);
      return { queued: false };
    }
    waiting.set(packId, job);
    notify();
    return { queued: true };
  }

  function tick() {
    if (closed || checking || !waiting.size) return;
    checking = true;
    // A blocked batch shares one lightweight read per project and one
    // capacity sample. No data is cached across ticks or a job start.
    const cycle = { projects: new Map() };
    try {
      for (const [packId, prior] of [...waiting]) {
        if (closed || waiting.get(packId) !== prior) continue;
        try {
          const job = inspect(packId, prior.cwd, prior, cycle);
          if (!job.reason) {
            cycle.projects.clear();
            cycle.limits = null;
            start(job);
          } else if (job.reason !== prior.reason) {
            waiting.set(packId, job);
            notify();
          }
        } catch (err) {
          waiting.delete(packId);
          notify({ packId, message: '已取消「' + prior.title + '」的排队请求。' + err.message, error: true });
        }
      }
    } finally {
      checking = false;
    }
  }

  function cancel(packId) {
    const job = waiting.get(packId);
    if (!job) return false;
    waiting.delete(packId);
    notify({ packId, message: '已取消「' + job.title + '」的排队请求。', error: false });
    return true;
  }
  function list() {
    return [...waiting.values()].map(({ packId, projectId, memberId, reason, workload }) => ({
      packId,
      projectId,
      memberId,
      reason,
      workload,
    }));
  }
  function close() {
    closed = true;
    waiting.clear();
    inFlight.clear();
  }
  return { enqueue, tick, list, cancel, close };
}

module.exports = { createQueue, authorizationStamp, applicableContext };
