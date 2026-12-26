# AgentOffice · AI 协作指南

供接入 `agentoffice` 的 Codex 会话使用。本文描述 0.1.0 的 20 个 MCP 工具。安装与排障见[用户手册](./README.md)和[接入指南](./接入指南.md)。

## 接入与验证

- 用户要求接入或排障时，先用 `codex.exe mcp get agentoffice --json` 检查启用状态、`transport.args` 和 `transport.cwd`。仅在确认未注册且用户授权接入时添加服务。遇到同名服务停用、脚本不同或状态不明时，先说明情况，保留原配置。
- 首次注册后，以及修复相同脚本的旧注册时，在用户配置文件（默认 `~/.codex/config.toml`，或 `$CODEX_HOME/config.toml`）的 `[mcp_servers.agentoffice]` 下核对 `cwd`。它应当是 `mcp.cjs` 所在的绝对目录。源码版取仓库下的 `bridge`，成品版取程序下的 `resources/app/bridge`。缺失或错误时仅修正此字段，不使用当前会话的工作目录，不重复添加配置节。
- 重新读取配置后，在当前会话查找并原生调用 `agentoffice.list({})`。空列表表示调用成功。命令行查询、脚本直连和其他会话的结果无法证明当前会话已连接。若工具仍未加载，说明验证未完成，提示用户完全退出并重开 Codex，在原会话重试。验证期间不要创建或修改项目。

## 确认执行方式

- **应用启动的单项任务**。如果启动指令要求只执行指定任务并返回结构化结果，直接跳到[托管交付](#托管交付)。桌面应用负责记录开始状态和执行结果。
- **外部 Codex 会话**。按以下流程使用 MCP。用户只要求查看时，限用 `list`、`status`、`changes`、`snapshot`、`inbox`。不要改状态、标已读、创建项目或启动作业。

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

一个非空 `sessionId` 只能绑定一个成员。拿不到真实会话编号时省略该字段，不要编造。接管前核实授权、旧会话状态和未交付成果。不要把角色名、显示名或短编号当作完整 ID。

## 读懂状态再决定下一步

| 字段 | 用法 |
| --- | --- |
| `progress.accepted`、`progress.total` | 以验收通过数表示交付进度。没有任务时 `acceptedPct` 为 `null`。 |
| `working`、`blocked`、`unmet` | 区分正在执行、受阻和所依赖的任务尚未通过验收。用 `unmet.items[].needs` 找出需要先验收的任务。 |
| `review` | `forScope` 表示验收人在当前范围内。仍须核对 `reviewerId` 是否为自己。 |
| `roles`、`members` | 同岗分工前查看现有负载。`freeIds` 列出空闲或休眠且没有未完成任务的候选成员。 |
| `ready`、`held` | 查看当前可申请开工的候选任务及暂缓原因。多个候选任务可能竞争同一个名额。 |
| `capacity.available`、`capacity.heavy.available` | 分别表示项目和所有项目共用的高负载任务的剩余名额。检查 `capacity.heavy.reason`，以 `startPack` 的实际结果为准。 |
| `reports` | 当前范围的直属未读汇报摘要。用 `inbox({memberId})` 获取完整未读内容。 |

`status` 只传 `projectId` 时显示全局，可用 `departmentId` 指定部门。每类列表默认最多给出 8 项。先看 `total`，不要把 `items.length` 当作总数。需要完整交付物时用 `snapshot({projectId, packId})`，需要历史版本时用 `snapshot({projectId, packId, view:"events"})`。

### 增量查询

收到新指令或需要继续决策时，调用 `changes({projectId, memberId, cursor})`。如果上轮使用了 `departmentId`，本轮保留相同范围。按返回顺序处理 `events`，成功处理后保存新游标，即使列表为空也要更新。

- `hasMore=true` 时用新游标读取下一页。默认每页 20 条，`limit` 范围为 1–100。
- 收到 `refresh`、游标失效、成员调岗或查询范围改变时，重新请求 `status`。
- 硬件瞬时负载和其他项目占用的名额不属于本项目事件。没有事件不等于资源没有变化。
- `snapshot` 的 `team`、`packs`、`reports`、`events` 视图及 `inbox` 支持 `offset` 和 `limit`。只有确需完整记录时才读 `view:"all"`。

## 建组与派工

以下示例按 **工具名 + JSON 参数** 表示。`P`、`A`、`D`、`B`、`C`、`W` 是占位符。用前面操作返回的完整 ID 替换，再把相关编号交给对应会话。示例分属不同角色，分别由对应会话执行。

**项目负责人 A** 在用户要求建组、且查重确认需要新建时调用。项目返回 `id=P`、`leadId=A`，部门返回 `id=D`、`leadId=B`。两次创建都会建立负责人，无需再注册同名主管。

```text
createProject {"name":"角色动作样片","leadName":"项目负责人","maxActive":4}
createDepartment {"projectId":"P","actorId":"A","name":"美术部","leadName":"美术主管"}
```

**部门主管 B** 创建员工，读取返回的 `id=C`。随后创建任务，读取 `id=W`。同一工种可有多名员工，优先复用具备相应能力的空闲成员。

```text
createMember {"departmentId":"D","actorId":"B","name":"青竹","role":"角色设计师","effort":"xhigh"}
createPack {"projectId":"P","actorId":"B","assigneeId":"C","title":"剑士全套动作","description":"完成待机、奔跑、攻击和受击四组动作，批量渲染到 assets/swordsman/ 并自检。","criteria":"透明背景、锚点一致、四组动作均可导入，附文件清单。","workload":"heavy"}
```

- 按能独立验收的成果分配任务。让同一人负责连贯的制作步骤。并行工作应划清写入目录，避免多人覆盖同一文件。
- 前置任务 ID放入 `dependsOn`。默认由直属上级验收。项目负责人自己的任务默认交用户验收。执行人不能验收自己的成果。
- 职责变化使用 `updateProject`、`updateDepartment`、`updateMember`。调岗由项目负责人在成员没有正在执行的任务时办理。已归档项目停止派工。
- 用 `updatePack` 调整待开始、待修改或受阻的任务。信息整理建议 `medium`，主管默认 `high`，复杂一线工作可用 `xhigh`。这些设置用于桌面托管，外部会话遵循所在客户端的设置。

## 开工、交付与返工

**一线成员 C** 先核对任务全文、前置验收、工作目录和权限。下列调用分布在不同工作阶段，不能把示例中的进度或成果当作事实写入。

```text
snapshot {"projectId":"P","packId":"W"}
startPack {"packId":"W","actorId":"C"}
progressPack {"packId":"W","actorId":"C","progress":60,"note":"待机与奔跑已完成导入自检。"}
submitPack {"packId":"W","actorId":"C","output":"四组动作位于 assets/swordsman/，文件清单见 manifest.json。已逐组验证透明背景、锚点和导入结果。"}
```

1. 只有 `startPack` 成功后才执行实际作业。一个成员同时只能执行一个任务。开工失败时读原因并结束本轮。调用本身不会启动其他会话。
2. 渲染、全量编译、批量转码等设为 `heavy`。普通任务默认 `normal`。推理强度和本机负载分别判断。发现漏标时先停止相关作业，将任务标记为受阻并请求主管调整，不能改成普通任务抢占名额。
3. `progressPack` 只在有实质变化时写入 0–99 的整数。遇阻时停止实际作业，用 `blockPack({packId, actorId, reason})` 写明受阻原因和恢复条件。解除后对原任务重新申请开工。
4. `submitPack` 提交实际成果位置、自检证据和未验证项。提交后为 `review`，进度 99%。提交验收或标记为受阻都会释放执行名额。

**验收人 B** 先核对交付物和验收标准，再二选一。退回必须给出具体意见。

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
