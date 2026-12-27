'use strict';

// Explicit whitelist shared by MCP and the command line client. No process
// spawning, workspace selection, SQL or model execution is exposed as a tool.
const { decisionView } = require('./status.cjs');
const { guide, topics } = require('./guide.cjs');
// Pin the implementation to this release. The database itself stays lazy.
const { Store, disciplines, phases, phaseSummary, activityKinds } = require('../core/store.cjs');
const artRule = '涉及美术制作或视觉走查时，建议设独立美术组。项目可标 hasArt=true，部门标 discipline=art，主管和一线默认 high。';
const departmentRule = '新增职能优先独立建组，使用 createDepartment，保留原组和人员。仅职责一致且符合独立性要求时复用。' + artRule;
const sessionRule = '若用户已明确授权为本项目后续新增成员创建独立会话，负责人在授权范围内直接查重、补建、绑定并回读，不重复确认。';
const dispatchScope = '派工、续办和返工都分列可修改范围和只读范围，注明各自适用的操作。不要在末尾笼统禁止写文件。';
const clarifyScope = '范围有歧义先停相关操作，用 blockPack(needsClarification=true) 请直属主管确认，不直接询问用户。';
const instructions =
  '建组或调整团队前先读 guide 的 project 章节。' + departmentRule + dispatchScope + clarifyScope +
  '含研发的项目必须读 engineering，设 hasDevelopment=true，配齐质量组和架构组，查 status.engineering。研发自检核心路径，质量组一人在原任务验收和复验，上级只抽看整体，不重复验收。美术和架构按需并行审查各自专项。按项目负责人、部门主管、一线成员三级分工。项目负责人和主管只能调度、查阅、运行现有检查、验收和汇报，禁止动手改代码、测试、配置或素材。仅一线成员可执行，集成、公共模块和小修也须下派。按完整成果分工，同岗可多人，人数可超过并发上限。外部协作一人一个独立 Codex 会话，不用子代理代替。开发岗默认 xhigh，勿沿用主管的 high。创建和继续会话时按成员 effort 显式传 thinking。创建会话用 snapshot 的 team 视图中 suggestedThreadTitle，成员名在前，避免用任务当标题。' +
  sessionRule + '详见 guide 的 sessions 章节。用 list 查项目。决策前用 status 传自己的 memberId，检查 delegation、context、departments 和 dispatch，保存 cursor。用 context 按需读项目规范。只有项目负责人决定发布内容。下次唤醒按原范围用 changes 查增量。用 snapshot 和 packId 查任务。写操作带自己的 actorId。各会话主动同步本人的工作，执行用 startPack，验收前用 updateMember 登记 activity=review、packId 和 expectedRevision，协调或整理汇报用 coordinate 或 report。详见 guide 的 workflow 章节。验收不通过用 reviewPack 退回原执行人，沿用原任务和会话，上级不代修。按可独立验收的成果派工，汇总后只向直属上级汇报。混合负载先读 guide 的 workload 章节，用 phases 安排同一任务，执行人用 progressPack 切换，requiresStart=true 时重新申请。纯渲染、转码、批量生成、全量编译等重活标记 workload=heavy。只有 startPack 成功后才能执行任务，失败就结束本轮等调度，不轮询。MCP 本身不会启动会话。';
const str = { type: 'string' };
const id = { type: 'string', minLength: 1, maxLength: 256 };
const text = { type: 'string', maxLength: 4000 };
const noteGuide = '给用户看，用 1–2 句短话，建议 32 字以内。只写成果和下一步，有问题先说影响。省略阶段、百分比、命令和日志。';
const evidenceGuide = '自检证据放 submitPack.output，验收证据放 reviewPack.feedback。长清单只附位置。';
const coverageGuide = '核对实际版本，复用同版有效证据。按风险补测，返修只查缺陷及受影响路径。小修和例行收尾无需整套发布检查。';
const progressGuide = 'note 用 1–2 句短话写成果，建议 32 字以内。有问题先说影响，省略阶段、百分比、命令和日志。下一步明确时，同次用 nextAction 写具体动作。';
const phaseNoteGuide = '传 nextPhase 时 note 只写已完成的事，省去「等待放行」「等名额」等临时状态。工具会自动更新阶段。';
// Match a status clause, not a description of a problem such as “已修复等待启动过久的问题”.
const mentionsScheduling = (note) => note.split(/[，,。；;！!\n]/u)
  .some((part) => /^(?:(?:正在)?(?:等待|等候|等|待).*(?:放行|名额|启动)|已放行)$/u.test(part.trim()));
const reportGuide = '用 1–2 句自然的话，建议 60 字以内。先说结果或问题的影响，再说下一步或需要谁做什么。省略人员名单、会话绑定、内部字段和日志。';
const completionGuide = '仅项目负责人在用户本次委托全部完成并核对交付后，用 report 传 completed=true 一次。进度、等待、单项验收和结束协调均不算完成。';
const sentences = new Intl.Segmenter('zh-CN', { granularity: 'sentence' });
const tooLong = (value, limit) =>
  Array.from(value).length > limit || Array.from(sentences.segment(value)).filter((s) => s.segment.trim()).length > 2;
const bool = { type: 'boolean' };
const ids = { type: 'array', items: id, uniqueItems: true };
const choice = (...options) => ({ type: 'string', enum: options });
const int = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const person = { name: str, description: text };
const login = { sessionId: { type: 'string', maxLength: 256 } };
const lead = { ...person, leadName: str, ...login };
const cap = {
  maxActive: { ...int(1, 100), description: '仅需手动限制时填写。新项目省略时根据整机持续负载自动调节。' },
};
const projectWork = {
  hasDevelopment: {
    ...bool,
    description: '项目是否包含软件研发。含研发填 true，按 guide 的 engineering 章节配齐质量组和架构组。不涉及研发填 false。更新时须传项目负责人的 actorId。',
  },
  hasArt: {
    ...bool,
    description: '按交付目标判断是否涉及美术，独立于 hasDevelopment。涉及角色、场景、动画、界面美术或视觉走查可填 true，项目级 status.art 提示建组建议。更新须传项目负责人的 actorId。',
  },
};
const functionTag = {
  discipline: {
    ...choice(...disciplines),
    description: '部门职能。development 研发，quality 质量组，architecture 架构组，art 美术组，other 其他。auto 仅按名称提示候选职能。设置时须传负责人的 actorId。',
  },
};
const member = {
  ...person, ...login, departmentId: id, role: str,
  effort: {
    ...choice('medium', 'high', 'xhigh'),
    description: '登记建议推理强度。新建一线成员省略时，美术组（art）默认 high，其他组默认 xhigh。开发岗用 xhigh，纯信息整理用 medium。质量组和架构组由负责人判断。另在 Codex 派工时传 thinking。',
  },
};
const workload = {
  ...choice('normal', 'heavy'),
  description: '整项重活设 heavy。轻重混合的任务用 phases，当前 workload 随阶段变化。见 guide 的 workload 章节。',
};
const phase = choice(...Object.keys(phases));
const pack = {
  title: str,
  description: text,
  criteria: text,
  writeScope: {
    type: 'string', minLength: 1, maxLength: 500,
    description: '新任务必填，调整时两项一起传。可修改的路径、模块、操作和产物位置。全程只读填“无”。',
  },
  readOnlyScope: {
    type: 'string', minLength: 1, maxLength: 500,
    description: '新任务必填。列出只供查阅的文件、证据或阶段，例如“看样时只读正式页和录屏”。无额外只读项填“无”，未授权项仍不可写。',
  },
  assigneeId: { ...id, description: '只能填 kind=worker 的一线成员 ID，不能填项目负责人或主管的 leadId。' },
  reviewerId: { ...id, description: '唯一验收人。研发组和质量组已标记职能时，研发任务默认选质量组一线成员，也可按专长指定一人。沿用原任务复验。' },
  dependsOn: ids,
  workload,
  phases: {
    type: 'array', items: phase, minItems: 1, uniqueItems: true,
    description: '负责人指定同一任务的阶段顺序，不能重复。轻量 analysis、development、check、report，高负载 build、verify、benchmark。性能基准测试期间只并行 analysis 和 report。',
  },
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
  '只读查阅 AI 协作指南。省略 topic 返回目录。建组读 project，按需设美术组。含研发必读 engineering（质量组、架构组）。独立会话用 sessions，主管用 department，一线成员用 worker，分阶段负载与基准测试用 workload，验收与返工用 review，共享规范用 context。按需查单章，只有明确需要全文时才用 all。无需项目或成员 ID。',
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
  '按 memberId 查进度、上下文与验收。activities 是本人登记的验收、协调和汇报整理，review.onStart 说明如何开始验收。使用实时 capacity 判断并行人数和高负载余量，sampling 提供采样摘要。管理者先看 delegation，核对 checkEffort 后按 dispatch 的 thinking 派工。项目级 art 提供美术组建议。研发项目全局看 engineering，按同名指南补齐质量组和架构组。分配新任务看 freeIds，继续原任务看 dispatch，包含等待中的成员。ready 是候选，held 给出暂缓原因。phase 表示当前阶段，resumePhase 提示继续原任务。可传 departmentId。每类默认 8 条，保存 cursor。',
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
  'heavyLog',
  '只读查询高负载任务的启动记录。默认只列最终被拒的申请，onlyRejected=false 包含成功和观察期暂缓。按项目筛选，可指定 packId、memberId，默认最近 10 条。仅在排障时查询。',
  { projectId: id, packId: id, memberId: id, onlyRejected: bool, ...pagination },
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
  '先读 guide 的 project 章节。涉及软件研发时设 hasDevelopment=true，读 engineering 并单独安排质量组和架构组。' + artRule +
    '登记项目负责人，返回 leadId。负责人不改交付物。默认省略 maxActive 自动调节并行人数，不限制团队规模。可传真实会话 ID。已有合适的项目封面时，创建后可用 setProjectCover 导入。',
  { ...lead, ...cap, ...projectWork },
  ['name'],
  false,
  false,
);
add(
  'updateProject',
  '修改目标、研发和美术标记、并发上限或归档状态。传 autoActive=true 恢复自动调节，传 maxActive 设人工上限。更换封面用 setProjectCover。',
  { projectId: id, ...person, ...cap, ...projectWork, autoActive: bool, archived: bool },
  ['projectId'],
);
add(
  'setProjectCover',
  '项目负责人设置、替换或清除项目封面。actorId 填项目 leadId。imagePath、imageBase64、clear=true 三选一。优先传本机绝对路径，导入后不依赖原文件。静态 PNG、JPEG、WebP，最多 8 MiB、单边 8192 像素、总计 16777216 像素。建议 3:1 横图，居中裁切。只返回封面信息。',
  {
    projectId: id,
    imagePath: { type: 'string', minLength: 1, maxLength: 4096, description: '本机已有图片的绝对路径，不接受网址。' },
    imageBase64: { type: 'string', minLength: 1, maxLength: 11184844, description: '无本机文件时传标准 Base64，可带图片 data URL 前缀。' },
    clear: { type: 'boolean', description: '传 true 恢复默认封面。' },
  },
  ['projectId', 'actorId'],
);
add(
  'createDepartment',
  '在受托范围内直接登记部门和主管，返回 leadId。' + departmentRule +
    '研发项目须有独立质量组和架构组，分别标记 discipline=quality、architecture。主管不兼任执行。用 createMember 补齐一线成员，允许同岗多人。登记不会启动会话。',
  { projectId: id, ...lead, ...functionTag },
  ['projectId', 'name'],
  false,
  false,
);
add(
  'updateDepartment',
  '用于原部门更名、细化职责、补标职能或用户明确要求的重组。不要把研发组改名为美术组来承担独立走查。' + departmentRule,
  { departmentId: id, ...person, ...functionTag },
  ['departmentId'],
);
add(
  'createMember',
  '为部门添加一线成员，同岗可多人。一人一个独立会话，用真实 sessionId 绑定。' + sessionRule +
    '开发岗默认 xhigh，美术组默认 high，纯整理用 medium，质量与架构由负责人判断。创建和继续会话时按 effort 传 thinking。',
  member,
  ['departmentId', 'name', 'role'],
  false,
  false,
);
add(
  'updateMember',
  '本人同步轻量工作，actorId 与 memberId 均填自己。开始验收用 activity=review 和 packId、expectedRevision。协调用 coordinate，整理汇报用 report。进展、暂停、完成携带 activityId，验收结论用 reviewPack 自动结束。正式任务用 startPack。也可单独修改资料，首次绑定传 sessionId 和空 expectedSessionId，解绑传空 sessionId。',
  {
    memberId: id,
    ...member,
    expectedSessionId: { ...login.sessionId, description: '仅在绑定与上次读取一致时更新。空字符串代表尚未绑定。' },
    status: { ...choice('idle', 'working', 'waiting', 'sleeping'), description: '兼容旧版。使用任务流程和 activity 同步工作。等待中、休眠和空闲根据任务与历史自动判断，无需手填。' },
    activity: { ...choice(...activityKinds), description: '本人开始 review、coordinate 或 report。用 progress 写进展，pause 暂停，finish 结束协调或整理。与资料和 status 分开调用。' },
    activityId: { ...id, description: '更新或结束本次登记时传上次返回的 activity.id，避免误结束后一次工作。' },
    packId: id,
    expectedRevision: version,
    note: { type: 'string', maxLength: 240, description: '更新进展时必填。' + noteGuide + '验收明细留给 reviewPack.feedback，勿逐文件登记。' },
  },
  ['memberId'],
);
add(
  'createPack',
  '先查重，只给一线成员分配完整成果。负责人传 actorId、writeScope 和 readOnlyScope。' + dispatchScope +
    '集成、测试、公共模块和小修也要下派。criteria 填验收标准，dependsOn 填前置任务 ID，混合负载用 phases。已标记 development 和 quality 时，研发原任务默认分给一名质量组一线成员验收，勿另开重复验收单。其他任务默认由直属主管验收。见 guide 的 engineering 和 workload 章节。',
  { projectId: id, ...pack, workload: { ...workload, default: 'normal' } },
  ['projectId', 'title', 'assigneeId'],
  false,
  false,
);
add(
  'updatePack',
  '调整待开始、受阻或待修改的任务。主管答复范围问题时同时传 writeScope 和 readOnlyScope，原任务重新进入待调度状态。质量主管可在首次提交前为本组接手的可编辑研发任务只改 reviewerId，限本组一线。保留高负载阶段。仅可派给一线成员。一线返工不能改派。旧主管任务安全停手后用原 packId 移交，保留已有成果。',
  { packId: id, ...pack, expectedUpdatedAt: id },
  ['packId', 'actorId'],
);
add(
  'startPack',
  '原一线执行人按当前阶段申请启动、返工或恢复。核对任务范围，传最新 expectedUpdatedAt。仅获准后执行当前阶段。' + clarifyScope +
    '遇启动观察期最多等两轮。失败结束本轮，等负责人调度，不轮询。此调用不启动模型。',
  { packId: id, expectedUpdatedAt: id },
  ['packId', 'actorId'],
);
add(
  'progressPack',
  '一线执行人记录整个任务的 0–99 进度。同时填 note 说明进展、nextAction 说明下一步。完成当前阶段后才传 nextPhase 和最新 expectedUpdatedAt 交接。返回 working 才能继续，todo 或 rework 需重新获准 startPack。见 guide 的 workload 章节。',
  { packId: id, progress: int(0, 99),
    note: { ...text, description: progressGuide + phaseNoteGuide + '自检证据放在 submitPack.output，勿逐文件登记。' },
    nextAction: { type: 'string', maxLength: 120, description: '下一步具体要做什么，建议 24 字以内，如「验证断网时能否启动」。不写调度状态或日志。不确定就省略。仅展示，不切换阶段或派工。' },
    nextPhase: phase, expectedUpdatedAt: id,
    pauseAfterPhase: { ...bool, description: '交接后释放名额，等待负责人安排下一阶段。' } },
  ['packId', 'actorId', 'progress'],
);
add(
  'blockPack',
  '记录任务受阻原因，释放名额。' + clarifyScope + '待开始、待修改或进行中均可请求确认。问题自动放入直属主管收件箱，无需另发 report。旧管理者任务先安全停手，记录交接内容后再用 updatePack 移交一线。',
  {
    packId: id, reason: text, expectedUpdatedAt: id,
    waitingForMemberId: { ...id, description: '普通受阻且明确在等某位成员时填对方的成员 ID。仅供展示，不发消息。确认范围时自动关联主管，省略此项。' },
    needsClarification: { ...bool, description: '派工范围不清或指令矛盾时填 true。reason 简述冲突和需要确认的具体操作。' },
  },
  ['packId', 'actorId', 'reason'],
);
add(
  'submitPack',
  '仅一线执行人提交。研发自检主流程、原缺陷和直接相关路径，交可运行版本。质量组在原任务按风险验收，不另开单。小修和例行收尾保留安全与版本核对，无需完整发布流程。',
  { packId: id, output: { type: 'string', maxLength: 60000, description: '成果位置、版本和运行入口、简短自检证据、未测项。逐文件明细附清单位置，无需重复登记。' },
    evidencePackId: { ...id, description: '验收还要等另一项任务交付同版材料时填该任务 ID，例如统一复拍。用于展示等待关系，对方提交或本项开始验收即结束等待材料，不限制验收或调度。' } },
  ['packId', 'actorId', 'output'],
);
add(
  'reviewPack',
  '指定验收人用 updateMember 登记一次 activity=review，传本次 expectedRevision 提交结论并自动结束登记。' + coverageGuide + '合并问题用 accept=false 退回原任务，按 handoff 交原一线成员，不代修。通过即完成，上级只抽查整体。',
  { packId: id, accept: bool, feedback: { ...text, description: '通过写版本、验证范围、结果与未测风险。退回合并问题、必要证据和复验标准。大段明细只附位置。' }, expectedRevision: version },
  ['packId', 'actorId', 'accept'],
);
add(
  'report',
  '合并后向直属负责人汇报。一般歧义先向直属主管确认，不直接询问用户。已用 blockPack 请求确认时勿重复上报。质量组按版本汇总结论与风险。上级只抽看整体，不层层签收。项目负责人的原文直接展示给用户。先讲结论，仅在确需立即介入时用 urgent。' + completionGuide,
  {
    fromId: id,
    completed: { ...bool, description: '只有项目负责人向用户提交最终完成汇报时填 true，触发桌面系统通知。actorId 和 fromId 都填本人。其他情况省略。' },
    text: { ...text, description: reportGuide + '例如「质量组和架构组已就位，原有三个组继续开发。」详细证据留在任务里。' },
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
    if (!Array.isArray(value) || value.length < (spec.minItems ?? 0)) throw Error(key + (key === 'phases' ? ' 需要阶段列表' : ' 需要 ID 数组'));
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
    if (key === 'note' && value.length > spec.maxLength)
      throw Error('进度备注上限 ' + spec.maxLength + ' 字符，建议只写 1–2 句摘要。' + evidenceGuide);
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
  // Existing clients can cache tool descriptions. Give the planning reminder
  // once per team lookup, never on individual binding checks or later pages.
  return {
    departments: raw.departments,
    ...(!selected && !args.offset && { staffingHint: departmentRule + sessionRule }),
    members: { ...members, items },
  };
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
        packs.map(({ id, title, status, progress, assigneeId, reviewerId, dependsOn, revision, workload, ...rest }) => ({
          id,
          title,
          status,
          progress,
          assigneeId,
          reviewerId,
          dependsOn,
          revision,
          workload,
          ...(rest.reviewing && { reviewing: true }),
          ...phaseSummary({ ...rest, status }),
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

// Existing Codex windows may still have the earlier tool schema cached.
// Only explicit, separate labels can stand in for the two new fields.
function readScopeLabels(args) {
  const description = (args.description || '').split(/\r?\n/);
  const labels = new Set();
  for (const [field, label] of [['writeScope', '可修改范围'], ['readOnlyScope', '只读范围']]) {
    const lines = description.map((s) => s.trim())
      .filter((s) => s.startsWith(label + '：') || s.startsWith(label + ':'));
    if (!lines.length) continue;
    const value = lines[0].slice(label.length + 1).trim();
    if (lines.length > 1 || (field in args && args[field] !== value))
      throw Error(label + '有多处定义或互相矛盾，请先统一任务说明和范围字段');
    args[field] = value;
    labels.add(lines[0]);
  }
  if (labels.size) {
    const body = description.filter((line) => !labels.has(line.trim())).join('\n').trim();
    if (body) args.description = body;
    else delete args.description; // A scope-only reply must not erase the original assignment.
  }
}

function invoke(db, name, params = {}, source = 'mcp') {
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
  if (name !== 'createProject' && ('hasDevelopment' in args || 'hasArt' in args || 'discipline' in args) && !args.actorId)
    throw Error('设置项目工作类型或部门职能时请传负责人的 actorId');
  if ('autoActive' in args && !args.actorId) throw Error('更改并行模式时请传项目负责人的 actorId');
  if ('phases' in args && !args.actorId) throw Error('设置阶段计划时请传负责人的 actorId');
  if (name === 'updateMember' && !args.activity && ['activityId', 'packId', 'expectedRevision', 'note'].some((k) => k in args))
    throw Error('同步成员工作时请传 activity');
  if (name === 'guide') return guide(args.topic);
  if (name === 'status' || name === 'changes') return decisionView(db, args);
  if (name === 'snapshot') return snapshot(db, args);
  if (name === 'inbox') return page(db.call('inbox', { memberId: args.memberId }), args);
  if (name === 'createPack' || name === 'updatePack') {
    readScopeLabels(args);
    if (name === 'createPack') args.requireScope = true;
    const item = db.call(name, args);
    return { ...item, scopeHint: dispatchScope + (item.scopeRequestId ? '主管需同时传两项范围才能解除等待。' : '') };
  }
  if (name === 'blockPack' && args.needsClarification === undefined && /^范围待确认[：:·\s]/u.test(args.reason))
    args.needsClarification = true;
  if (name === 'startPack') return db.call(name, { ...args, source });
  const result = db.call(name, args);
  // Clients may have cached an older tool description. Never reject or retry a saved update for style.
  if (name === 'submitPack')
    return { ...result, reviewHint: '只交给原任务的 reviewerId 验收，核对本次 revision。无需另建验收单或重复登记证据。' };
  if (name === 'reviewPack' && result.status === 'done')
    return { ...result, reviewHint: '原任务已完成。按批次汇报，上级只抽看整体。版本变化、异常或证据不足时交原验收人针对性补验。' };
  if (name === 'updateMember' && args.activity === 'report')
    return { ...result, reportHint: '整理完成后用 report 汇报。' + reportGuide + (result.kind === 'project' ? completionGuide : '') };
  if (name === 'updateMember' && args.activity === 'finish' && result.kind === 'project')
    return { ...result, reportHint: completionGuide };
  if (name === 'report' && (tooLong(result.text, 60) ||
      /\b(?:staffed|sessionId|memberId|packId|actorId|projectId|fromId|toId)\b|未绑定\s*0\b|\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/i.test(result.text)))
    return { ...result, reportHint: '本次已保存，无需重发。下次汇报请' + reportGuide };
  const { note } = args;
  const savedNote = name === 'progressPack' || (name === 'updateMember' && result.activity?.note === note);
  if (note && savedNote) {
    const handoff = name === 'progressPack' && args.nextPhase;
    const long = tooLong(note, 32);
    if (handoff && (long || mentionsScheduling(note)))
      return { ...result, noteHint: '本次已保存，无需重发。' + phaseNoteGuide + (long ? '建议用 1–2 句，32 字以内。' : '') };
    if (long) return { ...result, noteHint: '本次已保存，无需重发。' + (name === 'progressPack' ? progressGuide : noteGuide) + evidenceGuide };
    if (name === 'progressPack' && !handoff && !args.nextAction?.trim() && !/下一步|接下来|正在/.test(note))
      return { ...result, nextActionHint: '已保存，无需重发。下次有明确计划时一起传 nextAction。旧客户端可在 note 末尾另起一行写「下一步 · 具体动作」。' };
  }
  if (name === 'updateMember' && args.activity === 'review') return { ...result, reviewHint: coverageGuide };
  return result;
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
