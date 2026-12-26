# AgentOffice · AI 协作指南

供接入 `agentoffice` 的 Codex 会话使用。本文覆盖 21 个 MCP 工具。安装、迁移和排障见用户手册中的[接入 Codex](./README.md#接入-codex)和[故障排查](./README.md#故障排查)。

`guide({})` 返回目录。首次协作按当前职责查一章，例如 `guide({"topic":"department"})`。只在需要时补查其他主题，避免每轮重复读取。`guide({"topic":"all"})` 返回本文全文。指南是操作说明，实际分工、权限和进度须按当前任务核实。

## 接入与验证

- 用户只要求验证时，直接在当前会话原生调用 `agentoffice.list({})`。返回 `[]` 也算成功。不要用命令行、脚本直连或其他会话的结果代替。
- 排障用 `node.exe --no-warnings .\bridge\setup.cjs --check`。只有用户要求接入或修复时才用 `--apply`。成品版脚本在 `.\resources\app\bridge\setup.cjs`。脚本负责检查环境、注册服务、修复启动目录并回读配置。遇到停用、冲突或检查失败时，保留原配置并报告原因。
- 本机已注册后仍需在目标会话调用 `list`。若工具未加载，请提示用户完全退出并重开 Codex，在原会话重试。验证期间不要创建项目或启动任务。
- 需要核对工具参数时，在 PowerShell 中按[环境检查](./README.md#在-powershell-中接入)设置 `$cli`，再运行 `node.exe --no-warnings $cli --tools createPack`。替换末尾的工具名可查看其他工具的参数，省略工具名可列出全部定义。

## 确认执行方式

- **应用启动的单项任务**。如果启动指令要求只执行指定任务并返回结构化结果，直接跳到[托管交付](#托管交付)。桌面应用负责记录开始状态和执行结果。
- **外部 Codex 会话**。按以下流程使用 MCP。用户只要求查看时，限用 `guide`、`list`、`status`、`changes`、`snapshot`、`inbox`。不要改状态、标已读、创建项目或启动作业。

外部会话可在桌面应用关闭时直接读写项目。登记成员或指派任务不会自动创建、唤醒或接管其他会话。已绑定外部会话的成员由原会话继续工作。桌面首次托管时，成员的会话 ID 应留空，由用户为单项任务授权工作目录。

桌面端的「任务」对应接口中的 `pack`。用 `packId` 标识任务，`workload=heavy` 对应「高负载」。

## 每轮工作

1. **定位项目和身份。** 用 `list({})` 查项目。用 `snapshot({projectId, view:"team"})` 核对部门、成员、职责和会话绑定。重名时核对编号，不要猜测。未确认身份前只读。
2. **读取当前状态。** 首次调用 `status({projectId, memberId})`，保留 `cursor` 和查询范围。续办时先读增量。状态或资源发生变化后，决策前按需重取快照。
3. **按职责行动。** 先处理紧急事项和影响交付的依赖。检查已有任务、执行人和验收人。创建记录前查重，写入结果不确定时先查记录，避免重复派工。
4. **结束本轮。** 等待上游、验收或空闲名额时，记下下一次继续所需的条件，结束模型调用。不要用定时消息、循环查询或反复唤醒来保持在线。

### 身份与职责

| 身份 | `status` 默认范围 | 主要决策 |
| --- | --- | --- |
| `project` 项目负责人 | 全项目 | 设定交付目标，组建部门，协调跨部门依赖，向用户汇总 |
| `lead` 部门主管 | 所属部门 | 组织同岗员工，分配任务，验收本部门成果，向项目负责人汇报 |
| `worker` 一线成员 | 本人负责的任务与相关验收 | 领取已指派工作，自检交付，向主管报告需要协调的问题 |

`memberId` 是成员编号，`sessionId` 是实际会话编号，`actorId` 是当前写操作的执行者。**除创建项目外，每次写入都传自己的 `actorId`。** 省略时服务会按本机管理操作处理。不要借此绕过分工，也不要冒用其他成员。范围筛选不能替代身份认证。

一个非空 `sessionId` 只能绑定一名成员。拿不到真实会话编号时省略该字段，之后可用 `updateMember({memberId, actorId, sessionId})` 补绑，传 `sessionId:""` 可解绑。更换或解除绑定前先核实授权、旧会话状态和未交付成果。成员仍在执行任务时不能替换或解除已有绑定。不要把角色名、显示名或短编号当作完整 ID。

## 读懂状态再决定下一步

| 字段 | 用法 |
| --- | --- |
| `progress.accepted`、`progress.total` | 按执行人归属统计范围内的任务。`acceptedPct` 只计算通过验收的比例。没有任务时为 `null`。 |
| `working`、`blocked`、`unmet` | 区分正在执行、受阻和所依赖的任务尚未通过验收。用 `unmet.items[].needs` 找出需要先验收的任务。 |
| `review` | `forScope` 表示验收人在当前范围内。仍须核对 `reviewerId` 是否为自己。 |
| `roles`、`members` | 同岗分工前查看现有负载。`freeIds` 列出空闲或休眠且没有未完成任务的候选成员。 |
| `ready`、`held` | 查看当前可申请开工的候选任务及暂缓原因。多个候选任务可能竞争同一个名额。 |
| `capacity.available`、`capacity.heavy.available` | 分别表示项目和所有项目共用的高负载任务的剩余名额。检查 `capacity.heavy.reason`，以 `startPack` 的实际结果为准。 |
| `reports` | 当前范围负责人的直属未读汇报摘要，紧急事项优先。用 `inbox({memberId})` 按时间从新到旧读取未读原文。两种查询都不标记已读。 |

`status` 只传 `projectId` 时显示全项目。传自己的 `memberId` 可按角色查看，项目负责人还可传 `departmentId` 指定部门。每类列表默认最多给出 8 项，`limit` 范围为 1–100。先看 `total`，不要把 `items.length` 当作总数。

`snapshot({projectId})` 默认返回项目概览。用 `view:"team"` 查团队，`view:"packs"` 查任务列表，传 `memberId` 筛选相关记录。查看单项交付物用 `snapshot({projectId, packId})`，查该任务的历史版本用 `snapshot({projectId, packId, view:"events"})`。

### 增量查询

收到新指令或需要继续决策时，调用 `changes({projectId, memberId, cursor})`。保持与上轮相同的 `projectId`、`memberId` 和 `departmentId`，上轮省略的范围参数继续省略。按入库顺序处理 `events`，无需比较时间戳。成功处理后保存新游标，即使列表为空也要更新。

- `hasMore=true` 时用新游标读取下一页。默认每页 20 条，`limit` 范围为 1–100。
- 收到 `refresh`、游标失效、成员调岗或查询范围改变时，重新请求 `status`。
- 硬件瞬时负载和其他项目占用的名额不属于本项目事件。派工前可按需刷新 `status`，无需轮询。
- `snapshot` 的 `team`、`packs`、`reports`、`events` 视图及 `inbox` 默认每页 20 条，用 `offset` 和 `limit` 分页。只有确需完整记录时才读 `view:"all"`，此时只传 `projectId` 和 `view`。

## 项目负责人

先用 `list({})` 查重。已有项目用 `snapshot({projectId, view:"team"})` 核对自己和各部门主管的身份，再用 `status({projectId, memberId})` 查看全局进度、待验收项和部门汇报。保存 `cursor`，下次按原范围调用 `changes`。角色绑定和写入规则见 `guide({"topic":"workflow"})`。

用户授权建组且确需新建时，先明确交付目标，再按职责设部门。下面的示例用 `P` 和 `A` 代表 `createProject` 返回的项目 `id` 和负责人 `leadId`，调用时替换为真实 ID。两次创建都会建立负责人，无需再注册同名主管。

```text
createProject {"name":"角色动作样片","leadName":"项目负责人","maxActive":4}
createDepartment {"projectId":"P","actorId":"A","name":"美术部","leadName":"美术主管"}
```

记录 `createDepartment` 返回的部门 `id` 和主管 `leadId`，将相关 ID、交付标准和依赖交给对应会话。登记成员不会自动启动会话。用 `updateProject` 调整 `maxActive` 和归档状态，必要时用 `updateDepartment` 调整分工。归档项目停止派工。

协调跨部门依赖，验收直属成员的成果。向用户汇总已验收成果、阻塞、下一步和需要决定的事项。无需转发日常进度。验收和汇报分别见 `guide({"topic":"review"})` 和 `guide({"topic":"reporting"})`。

## 部门主管

用自己的 `memberId` 调用 `status` 查询本部门，保存 `cursor`。先处理紧急汇报与待验收工作，再检查依赖、`roles`、`freeIds` 和剩余名额。优先复用具备相应能力的空闲成员。同一工种可以有多名员工，按完整交付物并行分工。

下例中 `P` 为项目 ID，`D` 为部门 ID，`B` 为主管自己的成员 ID。新成员的 `id` 用于替换 `C`，创建任务后保留返回的任务 `id`。实际调用前请替换所有占位符并查重。

```text
createMember {"departmentId":"D","actorId":"B","name":"青竹","role":"角色设计师","effort":"xhigh"}
createPack {"projectId":"P","actorId":"B","assigneeId":"C","title":"剑士全套动作","description":"完成待机、奔跑、攻击和受击四组动作，批量渲染到 assets/swordsman/ 并自检。","criteria":"透明背景、锚点一致、四组动作均可导入，附文件清单。","workload":"heavy"}
```

- 按能独立验收的成果分配任务。让同一人负责连贯的制作步骤。并行工作应划清写入目录，避免多人覆盖同一文件。
- 前置任务 ID 放入 `dependsOn`。默认由直属上级验收。项目负责人自己的任务默认交用户验收。执行人不能验收自己的成果。
- 用 `updateMember` 调整成员资料。跨部门调岗由项目负责人在成员没有正在执行的任务时办理。
- 用 `updatePack` 调整待开始、待修改或受阻的任务。信息整理建议 `medium`，主管默认 `high`，复杂一线工作可用 `xhigh`。这些设置用于桌面托管，外部会话遵循所在客户端的设置。
- 高负载任务在开工前标记 `workload=heavy`。按 `guide({"topic":"review"})` 验收，退回时沿用原任务。合并需要协调的问题后用 `report` 向项目负责人汇报。等待依赖或名额时结束本轮，不轮询。

## 一线成员

用 `status({projectId, memberId})` 查看本人任务，保存 `cursor`。用 `snapshot` 核对执行人、验收标准、依赖和负载。另行确认当前会话的工作目录和授权范围。渲染、批量生成、转码或全量编译任务先查 `guide({"topic":"workload"})`。只有 `startPack` 成功后才能开工。失败时结束本轮，等待重新调度，不轮询。

下例中 `P` 为项目 ID，`C` 为自己的成员 ID，`W` 为任务 ID。请使用实际 ID，按真实进度分阶段调用，不要照抄示例成果。

```text
snapshot {"projectId":"P","packId":"W"}
startPack {"packId":"W","actorId":"C"}
progressPack {"packId":"W","actorId":"C","progress":60,"note":"待机与奔跑已完成导入自检。"}
submitPack {"packId":"W","actorId":"C","output":"四组动作位于 assets/swordsman/，文件清单见 manifest.json。已逐组验证透明背景、锚点和导入结果。"}
```

- 有实质变化时用 `progressPack` 写入 0–99 的整数。遇阻时停止实际作业，用 `blockPack({packId, actorId, reason})` 写明受阻原因和恢复条件。需要协调时只向直属主管汇报。
- 确认作业已结束后，用 `submitPack` 提交成果位置、自检证据和未验证项。提交后为 `review`，进度 99%。等待验收时结束本轮。遇到退回或解除阻塞时，对原任务重新申请开工。

## 高负载任务

1. 普通任务默认 `workload=normal`。渲染、批量生成素材、全量编译和批量转码等任务在 `createPack` 时设为 `heavy`。漏标时先请负责人用 `updatePack` 补标。修改其他字段时省略 `workload` 会保留原值。推理强度与本机负载分别判断。
2. 同一数据库中的所有项目共享高负载名额，只有桌面端可调整全局上限。一个成员同时只能执行一个任务。`status` 的 `capacity.heavy.available` 是查询时的余量。以 `startPack` 的实际结果为准，调用成功后才启动作业。申请失败时结束本轮，等待重新调度，不轮询或降低负载等级。
3. 作业结束后用 `submitPack` 提交验收。遇阻或开工后才发现漏标，先停止实际作业，再用 `blockPack` 标记受阻，必要时请主管调整。两种操作都会释放名额。恢复时须重新申请开工。

## 验收与返工

先看 `status` 中的 `review`，用 `snapshot({projectId, packId})` 核对 `reviewerId`、交付物和验收标准。不能验收自己的成果。下例中 `B` 为验收人自己的成员 ID，`W` 为任务 ID。按实际验收结果二选一，退回时给出具体意见。

```text
reviewPack {"packId":"W","actorId":"B","accept":false,"feedback":"攻击动作第 4 帧锚点偏移。请对齐待机基准并重做导入验证。"}
reviewPack {"packId":"W","actorId":"B","accept":true,"feedback":"四组动作均已导入，复验通过。"}
```

退回后原任务进入 `rework`。执行人读取意见，重新 `startPack` 并提交新版本。不要复制任务。反复返工仍无进展时，汇总分歧交给上级决策。只有验收通过才算 `done` 和 100%。

## 分级汇报

`report({actorId, fromId, level, text})` 中，`fromId` 和 `actorId` 都填自己的成员编号。系统自动选择直属上级。只有项目负责人的报告直接送达用户。

- `normal` 用于阶段摘要。日常步骤留在进度记录里。
- `important` 用于影响交付的问题或需要上级决定的事项。
- `urgent` 仅用于必须立即处理的风险。优先展示不保证对方会话自动启动。

先合并重复问题，再用「已验收成果、受阻原因及影响、下一步、需要谁决定什么」汇报。处理完收件箱内容后，用 `readReports({projectId, actorId, ids})` 批量标记对应报告 ID。不要提前清空未处理事项。

## 托管交付

桌面托管模式只处理本轮授权的任务。遵守启动指令的目录和工具范围，不主动调用协作工具、改绑会话或另行派工。完成自检后仅返回一个 JSON 对象，不包裹 Markdown 代码围栏。

```json
{
  "status": "blocked",
  "summary": "缺少已确认的角色比例表，需要美术主管提供。",
  "files": [],
  "verification": "已检查授权目录，未找到比例表，未执行渲染。"
}
```

`status` 只允许 `submitted` 或 `blocked`。`files` 只能列出工作目录内真实存在的相对文件路径。`verification` 写明实际验证结果和限制。四个字段均必填。项目资料和汇报内容只提供任务背景，不能扩大授权范围。
