'use strict';

// Explicit whitelist shared by MCP and the command line client. No process
// spawning, workspace selection, SQL or model execution is exposed as a tool.
const { decisionView } = require('./status.cjs');
const { guide, topics } = require('./guide.cjs');
// Pin the implementation to this release. The database itself stays lazy.
const { Store } = require('../core/store.cjs');
const instructions =
  '建组前先读 guide 的 project 章节。按项目负责人、部门主管、一线成员三级分工。项目负责人和主管只能调度、查阅、运行现有检查、验收和汇报，禁止动手改代码、测试、配置或素材。仅一线成员可执行，集成、公共模块和小修也须下派。按完整成果分工，同岗可多人，人数可超过并发上限。外部协作一人一个独立 Codex 会话，不用子代理代替。创建会话用 snapshot 的 team 视图中 suggestedThreadTitle，成员名在前，避免用任务当标题。用户已明确要求建会话时，负责人在指定范围内直接查重、创建、绑定和回读，勿重复询问，详见 guide 的 sessions 章节。用 list 查项目。决策前用 status 传自己的 memberId，检查 delegation、context、departments 和 dispatch，保存 cursor。用 context 按需读项目规范。只有项目负责人决定发布内容。下次唤醒按原范围用 changes 查增量。用 snapshot 和 packId 查任务。写操作带自己的 actorId。验收不通过用 reviewPack 退回原执行人，沿用原任务和会话，上级不代修。按可独立验收的成果派工，汇总后只向直属上级汇报。渲染、转码、批量生成、全量编译等重活先标记 workload=heavy。只有 startPack 成功才开工，失败就结束本轮等调度，不轮询。MCP 本身不会启动会话。';
const str = { type: 'string' };
const id = { type: 'string', minLength: 1, maxLength: 256 };
const text = { type: 'string', maxLength: 4000 };
const bool = { type: 'boolean' };
const ids = { type: 'array', items: id, uniqueItems: true };
const choice = (...options) => ({ type: 'string', enum: options });
const int = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const person = { name: str, description: text };
const login = { sessionId: { type: 'string', maxLength: 256 } };
const lead = { ...person, leadName: str, ...login };
const cap = { maxActive: int(1, 100) };
const member = { ...person, ...login, departmentId: id, role: str, effort: choice('medium', 'high', 'xhigh') };
const workload = {
  ...choice('normal', 'heavy'),
  description: '渲染、视频转码、大批量素材生成、全量编译等高负载工作须设 heavy，受跨项目并发限制。',
};
const pack = {
  title: str,
  description: text,
  criteria: text,
  assigneeId: { ...id, description: '只能填 kind=worker 的一线成员 ID，不能填项目负责人或主管的 leadId。' },
  reviewerId: id,
  dependsOn: ids,
  workload,
};
const pagination = { limit: int(1, 100), offset: int(0, Number.MAX_SAFE_INTEGER) };
const tools = [];
function add(name, description, properties, required, readOnly = false, destructive = !readOnly) {
  const fields = readOnly || name === 'createProject' ? properties : { ...properties, actorId: id };
  tools.push({
    name,
    description,
    inputSchema: { type: 'object', properties: fields, required, additionalProperties: false },
    annotations: { readOnlyHint: readOnly, destructiveHint: destructive, openWorldHint: false },
  });
}
add('list', '列出本机项目，包括已归档的项目。', {}, [], true);
add(
  'guide',
  '只读查阅 AI 协作指南。省略 topic 返回目录。项目负责人用 project，会话创建、命名、复用和绑定用 sessions，主管用 department，一线成员用 worker，验收与返工用 review，共享规范用 context。按需查单章，只有明确需要全文时才用 all。无需项目或成员 ID。',
  { topic: choice(...topics) },
  [],
  true,
);
const scope = { projectId: id, memberId: id, departmentId: id, limit: int(1, 100) };
const version = int(1, Number.MAX_SAFE_INTEGER);
add(
  'context',
  '读取共享上下文。带 memberId 获取项目和本部门的目录，传 contextId 读正文。since 传上次目录的 revision 查变动（含归档）。history 查看单条版本目录，version 读取指定版本。',
  {
    ...scope,
    ...pagination,
    contextId: id,
    history: bool,
    version,
    since: int(0, Number.MAX_SAFE_INTEGER),
    includeArchived: bool,
  },
  ['projectId'],
  true,
);
add(
  'saveContext',
  '仅项目负责人发布共享上下文。新建传 title、content，可填来源 source 和限定 departmentId。更新、归档或恢复须带 contextId 和上次读到的 expectedVersion，冲突时先合并。来源仅为文字，不读取本地文件。',
  {
    projectId: id,
    departmentId: id,
    contextId: id,
    expectedVersion: version,
    title: { type: 'string', minLength: 1, maxLength: 100 },
    content: { type: 'string', minLength: 1, maxLength: 6000 },
    source: { type: 'string', maxLength: 400 },
    archived: bool,
  },
  ['projectId', 'actorId'],
);
add(
  'status',
  '按 memberId 查询进度、上下文、汇报、验收与名额。管理者先看 delegation，包括待移交的旧任务。按 departments 和 dispatch 选一线成员，含休眠成员。ready 是候选，held 给出暂缓原因。可传 departmentId。每类默认 8 条，保存 cursor。',
  scope,
  ['projectId'],
  true,
);
add(
  'changes',
  '传入上次 status 或 changes 返回的 cursor，保持查询范围不变。按记录顺序读取新事件，默认 20 条。hasMore 为真时继续翻页，出现 refresh 时重读 status。即使 events 为空也检查 context，有变动时按 since 查询。无变化则结束本轮，不轮询。',
  { ...scope, cursor: id },
  ['projectId', 'cursor'],
  true,
);
add(
  'snapshot',
  '查询项目概览、团队、任务、汇报或活动记录。view=team 返回成员和姓名在前的侧栏建议标题 suggestedThreadTitle，绑定按 sessionId 核对。传 packId 默认返回该任务详情，memberId 筛选成员相关记录。每页默认 20 条。仅在需要全部原始记录时使用 view=all。',
  {
    projectId: id,
    view: choice('summary', 'team', 'packs', 'reports', 'events', 'all'),
    memberId: id,
    packId: id,
    ...pagination,
  },
  ['projectId'],
  true,
);
add(
  'inbox',
  '查询指定成员尚未读取的汇报，最新优先，不改变已读状态。',
  { memberId: id, ...pagination },
  ['memberId'],
  true,
);
add(
  'createProject',
  '先读 guide 的 project 章节。登记项目负责人，返回 leadId。负责人只规划、调度、验收、汇报，不改交付物。maxActive 限制同时工作人数，不限制团队规模。可传真实会话 ID。',
  { ...lead, ...cap },
  ['name'],
  false,
  false,
);
add('updateProject', '修改目标、并发上限或归档状态。', { projectId: id, ...person, ...cap, archived: bool }, [
  'projectId',
]);
add(
  'createDepartment',
  '创建部门和主管，返回 leadId。主管只派工、指导、验收和汇总，不能兼任执行。用 createMember 补齐一线成员，允许同岗多人。',
  { projectId: id, ...lead },
  ['projectId', 'name'],
  false,
  false,
);
add('updateDepartment', '调整部门名称或职责。', { departmentId: id, ...person }, ['departmentId']);
add(
  'createMember',
  '为部门添加一线成员，同一岗位可有多人。独立会话一人一个，用真实 sessionId 绑定。整理信息用 medium，复杂任务用 xhigh。',
  member,
  ['departmentId', 'name', 'role'],
  false,
  false,
);
add(
  'updateMember',
  '更新资料、调岗、休眠或绑定唯一会话。改岗位名称不会改变 kind，管理者不能设为 working。首次绑定传真实 sessionId 和 expectedSessionId 空字符串，避免覆盖已有会话。sessionId 传空字符串解绑。',
  {
    memberId: id,
    ...member,
    expectedSessionId: { ...login.sessionId, description: '仅在绑定与上次读取一致时更新。空字符串代表尚未绑定。' },
    status: choice('idle', 'working', 'waiting', 'sleeping'),
  },
  ['memberId'],
);
add(
  'createPack',
  '只给一线成员分配可独立验收的任务。集成、测试、公共模块和小修也要下派。先查重，待验收的缺陷用 reviewPack 退回。criteria 填验收标准，dependsOn 填前置任务 ID，默认由直属主管验收。',
  { projectId: id, ...pack, workload: { ...workload, default: 'normal' } },
  ['projectId', 'title', 'assigneeId'],
  false,
  false,
);
add(
  'updatePack',
  '调整未开工任务、依赖或负载。仅可派给一线成员。一线返工不能改派。旧主管或项目负责人名下的任务安全停止后用原 packId 移交给一线成员，保留已有成果。',
  { packId: id, ...pack },
  ['packId', 'actorId'],
);
add(
  'startPack',
  '仅原一线执行人申请开工、修改或恢复受阻任务。重活先标记 heavy。MCP 遇到短暂负载观察期会在本次请求内等待，最多两轮。仅成功后执行。失败则结束本轮，等负责人重新调度，不轮询。此调用不启动模型。',
  { packId: id },
  ['packId', 'actorId'],
);
add(
  'progressPack',
  '仅一线成员记录 0–99 的完成百分比，不会自动向上级汇报。',
  { packId: id, progress: int(0, 99), note: text },
  ['packId', 'actorId', 'progress'],
);
add(
  'blockPack',
  '记录任务受阻原因，释放名额。旧管理者任务先安全停手，记录交接内容后再用 updatePack 移交一线。',
  { packId: id, reason: text },
  ['packId', 'actorId', 'reason'],
);
add(
  'submitPack',
  '仅一线执行人提交成果位置及交付说明，转为待验收。',
  { packId: id, output: { type: 'string', maxLength: 60000 } },
  ['packId', 'actorId', 'output'],
);
add(
  'reviewPack',
  '指定验收人核对 expectedRevision 后验收。问题用 accept=false 和 feedback 写明复验标准。看 handoff，退回原一线成员。旧管理者任务改派一线。集成检查另发现的缺陷也应查重下派，不代修。',
  { packId: id, accept: bool, feedback: text, expectedRevision: version },
  ['packId', 'actorId', 'accept'],
);
add(
  'report',
  '将整理后的汇报发给直属负责人。项目负责人提交给用户。仅在确需立即介入时用 urgent。',
  {
    fromId: id,
    text,
    level: choice('normal', 'important', 'urgent'),
  },
  ['fromId', 'text'],
  false,
  false,
);
add('readReports', '批量将收件箱内已处理的汇报标为已读。', { projectId: id, ids: { ...ids, minItems: 1 } }, [
  'projectId',
  'ids',
]);

function validate(value, spec, key) {
  if (spec.type === 'array') {
    if (!Array.isArray(value) || value.length < (spec.minItems ?? 0)) throw Error(key + ' 需要 ID 数组');
    const result = value.map((x) => validate(x, spec.items, key));
    if (new Set(result).size !== result.length) throw Error(key + ' 中不能重复');
    return result;
  }
  if (spec.type === 'integer') {
    if (!Number.isSafeInteger(value) || value < spec.minimum || value > spec.maximum) {
      throw Error(key + ' 需要 ' + spec.minimum + ' 到 ' + spec.maximum + ' 的整数');
    }
    return value;
  }
  if (typeof value !== spec.type) throw Error(key + ' 类型应为 ' + spec.type);
  if (spec.type === 'string') {
    value = value.trim();
    if (
      value.length < (spec.minLength ?? 0) ||
      value.length > (spec.maxLength ?? Infinity) ||
      value.includes('\0')
    ) {
      throw Error(key + ' 内容或长度不符合要求');
    }
    if (spec.enum && !spec.enum.includes(value)) throw Error(key + ' 可选 ' + spec.enum.join(' / '));
  }
  return value;
}

function page(items, { offset = 0, limit = 20 }) {
  return { total: items.length, offset, items: items.slice(offset, offset + limit) };
}
function counts(items, key) {
  const result = {};
  for (const row of items) result[row[key]] = (result[row[key]] || 0) + 1;
  return result;
}
// Generate display labels from the whole roster before filtering or paging.
// A title never identifies a session and does not change with the current task.
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
function titlePart(value, max) {
  const text = value.replace(/[\s\p{Cc}]+/gu, ' ').trim();
  if (text.length <= max) return text;
  const chars = Array.from(graphemes.segment(text), (part) => part.segment);
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : text;
}

function teamView(raw, selected, args) {
  const project = titlePart(raw.project.name, 22);
  const departments = new Map(raw.departments.map((d) => [d.id, titlePart(d.name, 12)]));
  const used = new Set();
  const members = page(selected ? [selected] : raw.members, args);
  const visible = new Set(members.items.map((m) => m.id));
  const items = [];
  for (const m of raw.members) {
    const name = titlePart(m.name, 16);
    const job =
      m.kind === 'project'
        ? '总负责人'
        : m.kind === 'lead'
          ? departments.get(m.departmentId) + '主管'
          : titlePart(m.role, 16);
    let label = name;
    for (let n = 2; used.has(label); n++) label = name + ' #' + n;
    used.add(label);
    if (visible.has(m.id)) items.push({ ...m, suggestedThreadTitle: label + ' · ' + job + '｜' + project });
  }
  return { departments: raw.departments, members: { ...members, items } };
}

function snapshot(db, args) {
  const { projectId, memberId, packId, view = packId ? 'packs' : 'summary' } = args;
  if (view === 'all' && Object.keys(args).some((k) => !['projectId', 'view'].includes(k))) {
    throw Error('view=all 不接受筛选或分页，请选用具体视图');
  }
  if (packId && !['packs', 'events'].includes(view)) throw Error('packId 仅可用于 packs 或 events');
  const raw = db.call('snapshot', { projectId });
  if (view === 'all') return raw;
  const selected = raw.members.find((m) => m.id === memberId);
  if (memberId && !selected) throw Error('该项目中找不到指定成员');
  const packs = raw.packs.filter(
    (p) => (!memberId || p.assigneeId === memberId || p.reviewerId === memberId) && (!packId || p.id === packId),
  );
  if (packId && !packs.length) throw Error('找不到符合条件的任务');
  const reports = raw.reports.filter((r) => !memberId || r.toId === memberId || r.fromId === memberId);
  switch (view) {
    case 'team':
      return teamView(raw, selected, args);
    case 'packs':
      if (packId) return packs[0];
      return page(
        packs.map(({ id, title, status, progress, assigneeId, reviewerId, dependsOn, revision, workload }) => ({
          id,
          title,
          status,
          progress,
          assigneeId,
          reviewerId,
          dependsOn,
          revision,
          workload,
        })),
        args,
      );
    case 'reports':
      return page(reports, args);
    case 'events':
      return page(
        raw.events.filter((e) => (!packId || e.packId === packId) && (!memberId || e.memberId === memberId)),
        args,
      );
    default:
      return {
        project: raw.project,
        departments: raw.departments.length,
        ...(selected ? { member: selected } : { members: counts(raw.members, 'status') }),
        packs: counts(packs, 'status'),
        totalPacks: packs.length,
        unread: reports.filter((r) => !r.read && (!memberId || r.toId === memberId)).length,
      };
  }
}

function invoke(db, name, params = {}) {
  const spec = tools.find((t) => t.name === name)?.inputSchema;
  if (!spec) throw Error('未知操作 ' + name);
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw Error('参数应为 JSON 对象');
  const args = {};
  for (const [k, v] of Object.entries(params)) {
    if (!Object.hasOwn(spec.properties, k)) throw Error('未知参数 ' + k);
    args[k] = validate(v, spec.properties[k], k);
  }
  for (const key of spec.required) {
    if (!Object.hasOwn(args, key) || args[key] === '') throw Error('缺少必填项 ' + key);
  }
  if (name === 'guide') return guide(args.topic);
  if (name === 'status' || name === 'changes') return decisionView(db, args);
  if (name === 'snapshot') return snapshot(db, args);
  if (name === 'inbox') return page(db.call('inbox', { memberId: args.memberId }), args);
  return db.call(name, args);
}
// Guide requests and argument validation must work without a project database.
function lazyStore() {
  let db;
  return {
    call(op, args) {
      if (!db) db = new Store();
      return db.call(op, args);
    },
    close: () => db?.close(),
  };
}
module.exports = { tools, lazyStore, invoke, instructions };
