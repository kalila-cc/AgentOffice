// Build the timeline once per project snapshot, never once per clock tick.
// Old releases only recorded the system event headings. Don't scan free-form
// notes, infer owners from names, or treat every idle member as blocked.
function legacy(e, p) {
  const line = e.text.slice(0, 570).split('\n', 1)[0];
  const submitted = /^[^「]*提交「.*?」第 (\d+) 版 · /.exec(line);
  if (submitted) return { kind: 'submitted', revision: Number(submitted[1]) };
  if (/^[^「]*开始验收「.*」第 \d+ 版|^[^「]* · 验收中 · /.test(line))
    return { kind: 'reviewing', expiresAt: Date.parse(e.createdAt) + 3600000 };
  if (/^[^「]*暂停验收「/.test(line)) return { kind: 'paused' };
  const heading = /^「.*?」(进度 |第 \d+ 版通过验收|第 \d+ 版退回|受阻 · (等待直属主管确认范围 · )?)/.exec(line);
  if (heading) {
    if (heading[1] === '进度 ') {
      // A task parked between phases last reported progress at the
      // handoff. Match only the system heading, never the author's note.
      if ((p.status === 'todo' || p.status === 'rework') && p.phase && p.phase !== p.phases[0] &&
          e.memberId === p.assigneeId && line.slice(heading[0].length).startsWith(p.progress + '%'))
        return { kind: 'checkpoint' };
      return;
    }
    if (heading[1].startsWith('受阻')) return { kind: heading[2] ? 'scope' : 'blocked' };
    return { kind: heading[1].endsWith('退回') ? 'returned' : 'accepted' };
  }
  if (/^[^「]*(开始执行|开始返工|继续执行|恢复执行)「/.test(line)) return { kind: 'started' };
  if (/^(分配任务|调整任务|[^「]+移交任务)「/.test(line))
    return { kind: 'plan', legacy: true, cleared: line.endsWith('已确认可修改和只读范围') };
}

export function waitDuration(ms, precise = false) {
  if (!Number.isFinite(ms)) return '时间未知';
  if (ms > 0 && ms < 1000) return '不足1秒';
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours) {
    const days = hours >= 24 ? Math.floor(hours / 24) + '天' : '';
    const parts = days + hours % 24 + '小时' + minutes % 60 + '分';
    return precise ? parts + String(seconds % 60).padStart(2, '0') + '秒' : parts;
  }
  return minutes ? minutes + '分' + String(seconds % 60).padStart(2, '0') + '秒' : seconds + '秒';
}

// Event order breaks ties within the same millisecond. Missing timestamps sort last.
const start = (r) => Number.isFinite(r.since) ? r.since : -Infinity;
const newest = (a, b) => start(b) - start(a) || (a.index ?? Infinity) - (b.index ?? Infinity);

export function buildWaits(data, now = Date.now()) {
  const packs = new Map(data.packs.map((p) => [p.id, p]));
  const people = new Map(data.members.map((m) => [m.id, m]));
  const bosses = new Map(data.departments.map((d) => [d.id, d.leadId]));
  const logs = new Map(), accepted = new Map(), submitted = new Map();
  const active = [], history = [], byTask = new Map(), pendingTasks = [];
  for (let i = data.events.length - 1; i >= 0; i--) {
    const e = data.events[i];
    if (!e.packId || !packs.has(e.packId)) continue;
    const info = e.waitInfo || legacy(e, packs.get(e.packId));
    const at = Date.parse(e.createdAt);
    if (!info || !Number.isFinite(at)) continue;
    if (!logs.has(e.packId)) logs.set(e.packId, []);
    logs.get(e.packId).push({ ...info, at, index: i, memberId: e.memberId, text: e.text });
    if (info.kind === 'accepted') accepted.set(e.packId, at);
    if (info.kind === 'submitted') {
      if (!submitted.has(e.packId)) submitted.set(e.packId, []);
      submitted.get(e.packId).push({ at, index: i });
    }
  }
  for (const p of data.packs) {
    const timeline = logs.get(p.id) || [];
    const links = new Map();
    const lastOldPlan = timeline.findLast((e) => e.legacy);
    const knownPlan = timeline.some((e) => e.dependsOn);
    let pending, checking, expiry, revision, reviewerId, evidence, owner = p.assigneeId;
    let assigned, ready;
    const emit = (item, until, outcome) => {
      const row = { p, ...item, until, outcome };
      if (row.target) row.toId = row.target.assigneeId;
      // Keep a selected handoff in view as it moves from the queue into QA.
      const keyKind = row.kind === 'result' ? 'review' : row.kind;
      row.key = [p.id, keyKind, row.since, row.target?.id, row.revision, row.period].join('/');
      if (until != null) {
        if (until >= row.since) {
          history.push(row);
          if (item.kind === 'dependency' && until > (ready?.at ?? 0)) ready = { at: until };
        }
      } else if (p.status !== 'done') active.push(row);
    };
    const endDependency = (id, removedAt, action) => {
      const item = links.get(id);
      links.delete(id);
      const done = accepted.get(id) ?? (item.target.status === 'done' ? Date.parse(item.target.updatedAt) : undefined);
      if (done != null && (removedAt == null || done <= removedAt)) {
        if (done > item.since) emit(item, done, '前置任务已验收');
      } else if (removedAt != null) emit(item, removedAt, action);
      else if (['todo', 'blocked', 'rework'].includes(p.status)) emit(item);
    };
    const plan = (ids, since, approximate = false, index) => {
      const current = new Set(ids);
      for (const id of links.keys()) {
        if (!current.has(id)) endDependency(id, since, '已移除依赖');
        else if (links.get(id).fromId !== owner) endDependency(id, since, '已变更执行人');
      }
      for (const id of current) {
        const target = packs.get(id);
        if (!target || id === p.id || links.has(id)) continue;
        links.set(id, { kind: 'dependency', since, index, fromId: owner, target, approximate });
      }
    };
    let period = 0;
    const queue = (since, index) => {
      pending = { kind: 'review', fromId: owner, toId: reviewerId, since, index, revision, period: ++period };
      checking = null;
      expiry = null;
    };
    const finish = (at, outcome) => {
      if (pending) emit(pending, at, outcome);
      pending = null;
    };
    // Submission can precede a shared build. Split the two intervals at its
    // first delivery, or stop waiting earlier if QA has actually begun.
    const advance = (at) => {
      if (pending?.kind === 'evidence' && evidence?.at <= at) {
        finish(evidence.at, '验收材料已提交');
        queue(evidence.at, evidence.index);
      }
      if (expiry && expiry <= at) queue(expiry);
    };
    for (const e of timeline) {
      advance(e.at);
      switch (e.kind) {
        case 'plan':
          if (!assigned || e.memberId !== owner) assigned = ready = e;
          if (e.cleared) ready = e;
          owner = e.memberId;
          if (e.dependsOn) plan(e.dependsOn, e.at, false, e.index);
          // A legacy plan recorded no IDs. Only the last edit can establish
          // a lower bound, and only if no later plan replaced those links.
          else if (e === lastOldPlan && !knownPlan) plan(p.dependsOn, e.at, true, e.index);
          else if (links.size) plan(links.keys(), e.at, false, e.index);
          if (e.cleared) finish(e.at, pending?.kind === 'scope' ? '主管已确认范围' : '已移交任务');
          break;
        case 'scope':
        case 'blocked':
          owner = e.memberId;
          pending = { kind: e.kind, fromId: owner, toId: e.toId ??
            (e.kind === 'scope' ? bosses.get(people.get(owner)?.departmentId) : undefined),
            since: e.at, index: e.index, note: e.text.replace(/^「.*?」受阻 · (等待直属主管确认范围 · )?/, '') };
          break;
        case 'checkpoint':
          ready = e;
          break;
        case 'started':
          ready = null;
          finish(e.at, '已恢复执行');
          owner = e.memberId;
          break;
        case 'submitted': {
          owner = e.memberId;
          reviewerId = e.reviewerId ?? p.reviewerId;
          revision = e.revision;
          queue(e.at, e.index);
          const target = packs.get(e.evidencePackId);
          if (target) {
            pending = { kind: 'evidence', fromId: owner, target, since: e.at, index: e.index, revision };
            evidence = submitted.get(target.id)?.find((event) => event.index < e.index);
          }
          break;
        }
        case 'reviewing':
          reviewerId = e.memberId || reviewerId;
          if (pending?.kind === 'review') pending.toId = reviewerId;
          // Starting QA ends the queue, but the submitter still needs the
          // verdict. Progress updates renew the lease, not the start time.
          if (pending) checking = {
            since: pending.kind === 'review' ? pending.since : e.at,
            index: pending.kind === 'review' ? pending.index : e.index,
            reviewStartedAt: e.at,
          };
          finish(e.at, '已开始验收');
          expiry = typeof e.expiresAt === 'number' ? e.expiresAt : Date.parse(e.expiresAt);
          break;
        case 'paused':
          queue(e.at, e.index);
          break;
        case 'accepted':
        case 'returned':
          if (e.kind === 'returned') ready = e;
          if (pending?.kind === 'review' && e.memberId) pending.toId = e.memberId;
          finish(e.at, '已收到验收结论');
          checking = null;
          expiry = null;
          break;
      }
    }
    owner = p.assigneeId;
    // Old edits didn't say which dependencies changed. Only claim the
    // provable lower bound for a link that has no structured start.
    plan(p.dependsOn, Date.parse(p.updatedAt), true);
    for (const id of links.keys()) endDependency(id);
    advance(now);
    // An open assignment can explain a waiting member without proving a
    // blocker. Keep these observations out of active, history and byTask.
    if (p.status !== 'done') {
      const queued = p.status === 'todo' || p.status === 'rework';
      const event = queued ? ready : assigned;
      pendingTasks.push({ p, since: event?.at ?? Date.parse(p.updatedAt), index: event?.index,
        approximate: !event || !!event.legacy, queued });
    }
    if (p.status === 'review' && p.reviewing) {
      const activity = people.get(p.reviewerId)?.activity;
      const started = activity?.packId === p.id ? Date.parse(activity.startedAt) : NaN;
      emit({ kind: 'result', fromId: owner, toId: p.reviewerId, revision: p.revision, period,
        ...(checking ?? { since: started, reviewStartedAt: started, approximate: true }) });
    } else if (p.status === 'review') {
      if (!['review', 'evidence'].includes(pending?.kind))
        pending = { kind: 'review', since: Date.parse(p.updatedAt), fromId: owner,
          toId: p.reviewerId, revision: p.revision, approximate: true };
      emit(pending);
    }
    if (p.status === 'blocked') {
      const scope = !!p.scopeRequestId;
      const row = ['scope', 'blocked'].includes(pending?.kind) ? pending :
        { kind: scope ? 'scope' : 'blocked', since: Date.parse(p.updatedAt), approximate: true,
          toId: scope ? bosses.get(people.get(owner)?.departmentId) : undefined };
      emit({ ...row, note: p.feedback, fromId: owner });
    }
  }
  active.sort(newest);
  pendingTasks.sort(newest);
  history.sort((a, b) => b.until - a.until);
  // Select by the person waiting, not the reviewer or the prerequisite's
  // owner. Keep every link for task details and for the next live snapshot.
  const latestByMember = new Map();
  for (const row of active) {
    if (!latestByMember.has(row.fromId)) latestByMember.set(row.fromId, row);
    if (!byTask.has(row.p.id)) byTask.set(row.p.id, []);
    byTask.get(row.p.id).push(row);
  }
  return { active, history, byTask, latestByMember, pendingTasks };
}

// Each waiting member owns exactly one outgoing edge. Share the task at
// the other end, never a colleague's edge or the start of their clock.
export function memberWaits(data, waits, isWaiting) {
  const entries = new Map(data.members.filter(isWaiting).map((m) => [m.id, { member: m }]));
  const team = new Map(data.members.map((m) => [m.id, m.departmentId]));
  const leads = new Map(data.departments.map((d) => [d.id, d.leadId]));
  const lead = (p) => leads.get(team.get(p.assigneeId));
  const owner = data.project.leadId;
  const direct = [...waits.latestByMember.values()].filter((r) => entries.has(r.fromId));
  const links = [...direct];
  for (const row of direct) entries.get(row.fromId).row = row;
  function add(id, kind, item = {}) {
    const entry = entries.get(id);
    if (!entry || entry.row) return;
    const { p } = item;
    const timed = kind === 'assigned' && item.queued;
    const row = { fromId: id, p, kind, context: true, key: [kind, id, p?.id].join('/'),
      ...(timed && { since: item.since, approximate: item.approximate }) };
    if (kind === 'reviewer' && item.kind === 'evidence') {
      row.target = item.target;
      row.toId = item.toId;
    }
    entry.row = row;
    links.push(row);
  }
  // Use the handoff time, not a task edit or a later review progress update.
  for (const row of waits.active) {
    if (row.p.status === 'review') add(row.p.reviewerId, 'reviewer', row);
    if (row.kind === 'scope') add(row.toId, 'confirm', row);
  }
  for (const item of waits.pendingTasks) add(item.p.assigneeId, 'assigned', item);
  // Prefer a delivery with a visible prerequisite. Point to the exact
  // task so that the next link follows it, even across departments.
  for (const row of direct) {
    add(lead(row.p), 'department', row);
    add(owner, 'project', row);
  }
  for (const item of waits.pendingTasks) {
    add(lead(item.p), 'department', item);
    add(owner, 'project', item);
  }
  // Coordination and reporting can outlast the last task. Do not invent
  // a prerequisite or silently drop the member when no task is attached.
  for (const id of entries.keys()) add(id, 'unlinked');
  return { entries, links };
}
