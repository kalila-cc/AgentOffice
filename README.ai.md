# AgentOffice · AI 协作指南

供接入 `agentoffice` 的 Codex 会话使用。本文覆盖 24 个 MCP 工具。安装、迁移和排障见用户手册中的[接入 Codex](./README.md#接入-codex)和[故障排查](./README.md#故障排查)。

**只有一线成员（`kind=worker`）可以动手制作或修改交付物。** 项目负责人（总负责人）和部门主管负责调度、检查、验收和汇报。发现问题先停在定位和取证这一步，再下派给一线成员。集成、公共模块、测试用例和一行小修同样适用。


`guide({})` 返回目录。建组或调整团队前先读 `guide({"topic":"project"})`，含研发的项目还要读 `guide({"topic":"engineering"})`，安排质量组和架构组。主管和一线成员分别查 `department`、`worker`。只在需要时补查其他主题，避免每轮重复读取。`guide({"topic":"all"})` 返回本文全文。指南是操作说明，实际分工、权限和进度须按当前任务核实。

## 接入与验证

- 用户只要求验证时，直接在当前会话原生调用 `agentoffice.list({})`。返回 `[]` 也算成功。不要用命令行、脚本直连或其他会话的结果代替。
- 排障用 `node.exe --no-warnings .\bridge\setup.cjs --check`。只有用户要求接入或修复时才用 `--apply`。成品版脚本在 `.\resources\app\bridge\setup.cjs`。脚本负责检查环境、注册服务、修复启动目录并回读配置。遇到停用、冲突或检查失败时，保留原配置并报告原因。
- 本机已注册后仍需在目标会话调用 `list`。验证期间不要创建项目或启动任务。核对热更新时原生调用 `guide({})`，将 `runtime.revision` 前 12 位与桌面「接入 Codex」中的版本对比。有 `runtime.warning` 时说明原因。缺少版本信息可能是旧连接。不要为更新中断执行、重启客户端或重新派工。
- 兼容更新在已有调用完成后生效。新工具可能受客户端缓存影响，即使指南提及也要核实当前会话能否调用。缺少工具时继续能做的工作，待空闲后再刷新或重连。不得通过其他操作绕过工具的权限限制。
- 需要核对工具参数时，在 PowerShell 中按[环境检查](./README.md#在-powershell-中接入)设置 `$cli`，再运行 `node.exe --no-warnings $cli --tools createPack`。替换末尾的工具名可查看其他工具的参数，省略工具名可列出全部定义。

## 确认执行方式

- **桌面端只读展示。** 组织架构、任务、验收、汇报、共享上下文和资源上限都只能查看。请勿指引用户去桌面端编辑、派工、标记已读、验收或启动会话。
- **外部 Codex 会话**。按以下流程使用 MCP。用户只要求查看时，限用 `guide`、`context`、`list`、`status`、`changes`、`snapshot`、`inbox`、`heavyLog`。不要改状态、标已读、创建项目或启动作业。

Codex 会话在桌面应用关闭时也能通过 MCP 读写项目。每位实际参与工作的成员使用一个可在侧栏单独打开、继续对话的 Codex 会话。登记成员或指派任务不会自动创建、唤醒或接管其他会话。已绑定的成员由原会话继续工作。

桌面端的「任务」对应接口中的 `pack`。用 `packId` 标识任务，`workload=heavy` 对应「高负载」。

## 每轮工作

**每个会话通过 MCP 同步自己的工作。** 桌面端根据本机会话的轮次显示「工作中」，这不能代替 MCP 登记。只查状态、等待或接到通知时无需登记。开始实际工作前，按以下方式登记，成功后再继续。

工作结束后按对应流程提交、验收或结束登记。工具自动判断等待中、休眠和空闲，不要额外调用 `updateMember` 手填这些状态。旧项目也无需批量补报。

旧会话的参数提示可能滞后。已核实本指南且确实要开始工作时，按下方示例原生调用 `updateMember`，以返回的 `activity.id` 为准。若客户端拒绝新参数或调用结果不明确，先用 `status` 核对，勿重复提交。已在进行的工作按原流程安全收尾，等空闲后刷新工具清单或重连。不要改写岗位说明、冒用其他成员或重复创建任务来模拟状态。

- 执行已分配的任务用 `startPack`，进展用 `progressPack`，交付用 `submitPack`，受阻用 `blockPack`。已有任务不重复登记。
- 指定验收人开始检查时用 `updateMember`，传 `activity:"review"`、原任务的 `packId` 和本次 `expectedRevision`。验收通过或退回均由 `reviewPack` 自动结束登记。详见 `guide({"topic":"review"})`。
- 负责人或主管实际协调多项工作时用 `activity:"coordinate"`，集中整理汇报用 `activity:"report"`。完成后用 `finish`。登记不会发送汇报。合并后用 `report` 上报，写 1–2 句自然的话，建议 60 字以内。先说结果或影响，再说下一步或需要的决定。详见 `guide({"topic":"reporting"})`。

**进度备注是给用户看的。** `progressPack` 和 `updateMember` 的 `note` 用 1–2 句短话，建议 32 字以内。说清完成了什么、接下来做什么。有问题先说对用户的影响。省略任务名、阶段、百分比、文件路径、命令和日志。例如「切换场景仍会卡顿，正在排查原因。」收到 `noteHint` 表示本次已保存，下次按提示调整即可，不要重发。

**切换阶段时只写已完成的事。** `progressPack` 带 `nextPhase` 时，可以省略 `note`，也可以写「旧存档已能正常读取。」省去「等待放行」「已启动」等临时状态。工具会根据实际调度更新卡片，获准后无需补发进度。

以上 `updateMember` 的 `actorId` 和 `memberId` 都填本人。保留返回的 `activity.id`，后续作为 `activityId` 传入。例如主管 B 先协调分工，再结束登记。

```text
updateMember {"actorId":"B","memberId":"B","activity":"coordinate","note":"核对两组的交付顺序"}
updateMember {"actorId":"B","memberId":"B","activity":"finish","activityId":"A"}
```

将 A 换成本次登记 ID。实质性进展用 `activity:"progress"` 加 `activityId` 和简短 `note`，中途停止用 `activity:"pause"` 加 `activityId`，继续时重新登记。轻量工作登记从开始或最近一次更新起 60 分钟失效，届时先查 `status`，不要定时唤醒或发送心跳。耗时构建、性能测试等按正式任务申请资源。

**先查 `kind`，再决定是否动手。** 项目负责人和主管不得编辑工程文件、写补丁或代交。可以查阅、复现、运行已有的非破坏性检查和记录证据。要改代码、配置、测试、素材、文档或构建脚本时，先查重并下派一线成员。请勿以临时脚本、角色改名、冒用一线身份或“先修再交接”绕过分工。


执行任务前和验收前都要查看 `status.context`，按需用 `context` 读取相关规范。续办时检查 `changes.context`，即使 `events` 为空也要处理。详见 `guide({"topic":"context"})`。

1. **定位项目和身份。** 用 `list({})` 查项目。用 `snapshot({projectId, view:"team"})` 核对部门、成员、职责和会话绑定。重名时核对编号，不要猜测。未确认身份前只读。
2. **读取当前状态。** 首次调用 `status({projectId, memberId})`，保留 `cursor` 和查询范围。续办时先读增量。状态或资源发生变化后，决策前按需重取快照。
3. **按职责行动。** 先处理紧急事项和影响交付的依赖。检查已有任务、执行人和验收人。创建记录前查重，写入结果不确定时先查记录，避免重复派工。
4. **结束本轮。** 等待上游、验收或空闲名额时，记下下一次继续所需的条件，结束模型调用。不要用定时消息、循环查询或反复唤醒来保持在线。

### 身份与职责

| 身份 | `status` 默认范围 | 主要决策 |
| --- | --- | --- |
| `project` 项目负责人 | 全项目 | 制定目标，协调跨部门依赖，指定牵头主管，整体验收和向用户汇总。禁止自行制作、集成改码或修复 |
| `lead` 部门主管 | 所属部门 | 制定验收标准、派工、技术指导、复验和汇总。禁止亲自制作或代修 |
| `worker` 一线成员 | 本人负责的任务与相关验收 | 领取完整任务，在授权范围内制作、自测、提交和返工，向主管报告阻塞 |

`memberId` 是成员编号，`sessionId` 是实际会话编号，`actorId` 是当前写操作的执行者。**除创建项目外，每次写入都传自己的 `actorId`。** MCP 和 CLI 在更新研发标记、设置部门职能、发布共享上下文、修改已有任务、启动任务、更新进度、标记受阻、提交和验收时要求此参数。不要冒用其他成员，范围筛选不能替代身份认证。

一个非空 `sessionId` 只能绑定一名成员。拿不到真实会话编号时省略该字段，之后可用 `updateMember({memberId, actorId, sessionId})` 补绑，传 `sessionId:""` 可解绑。更换或解除绑定前先核实授权、旧会话状态和未交付成果。成员仍在执行任务时不能替换或解除已有绑定。不要把角色名、显示名或短编号当作完整 ID。

## 读懂状态再决定下一步

桌面端只把确认会话正在运行的成员计入「工作中」。会话结束时，仍有未完成工作的成员显示「等待中」。会话运行不代表已领任务，上轮结束也不代表交付。不要依据会话信号派工、唤醒会话、释放名额或改写状态。继续按任务、验收记录与 `dispatch` 安排工作。

`members.items[].status` 和 `snapshot` 只反映协作记录。任务已开始执行或已登记验收、协调、整理汇报时为 `working`，即使会话本轮已结束。其余成员有未完成任务或待本人验收的交付物时为 `waiting`（等待中）。主管按本部门、项目负责人按全项目判断未完成任务。当前无待办时，有工作记录的为 `sleeping`（休眠），从未开展工作的为 `idle`（空闲）。旧项目按已有记录判断。具体活动看 `activity`，不要把 `registeredStatus` 当作当前状态。

| 字段 | 用法 |
| --- | --- |
| `progress.accepted`、`progress.total` | 按执行人归属统计范围内的任务。`acceptedPct` 只计算通过验收的比例。没有任务时为 `null`。 |
| `working`、`blocked`、`unmet` | 区分正在执行、受阻和所依赖的任务尚未通过验收。用 `unmet.items[].needs` 找出需要先验收的任务。 |
| `review` | `forScope` 表示验收人在当前范围内。核对 `reviewerId` 是否为自己。开始检查按 `onStart` 登记，`inProgress:true` 表示正在验收。发现问题按 `onFailure` 退回原执行人，不代修。 |
| `activities` | 查看验收、协调、整理汇报的登记、进展与到期时间。与 `working` 中的正式任务一起核对，避免重复派工。 |
| `delegation` | 项目和部门视角的职责提示。先看 `rule` 和 `onIssue`。如果有 `needsDelegation`，按列表中各项的 `next` 把旧管理者任务交接给一线成员。 |
| `delegation.checkEffort` | 列出已标为 `development` 的部门内，建议强度低于 `xhigh` 的一线成员。按实际岗位核对，保留用户指定的档位和纯整理岗。超出列表上限时分页查 `snapshot` 的 `team` 视图。 |
| `members.items[].effort`、`dispatch[].thinking` | 前者是成员登记的建议推理强度。派工时把后者显式传给 Codex 的 `thinking` 参数。验收看本范围内的 `review.items[].thinking`。桌面端独立读取绑定会话的推理强度，更新派工建议不会修改会话设置。 |
| `departments` | `workers` 是一线人数，`leadOpen` 是主管名下尚未完成的旧任务数，`unbound` 是包括主管在内未绑定会话的成员数。部门没有一线成员时先补齐岗位。 |
| `engineering` | 研发项目的全局视图。核对 `quality` 和 `architecture` 是否已配齐。发现缺口先读 `guide({"topic":"engineering"})`，人员齐备只说明可以安排审查。 |
| `roles`、`members` | 按 `kind` 区分层级，`hasSession` 表示已记录会话 ID。`freeIds` 只列空闲或休眠且没有未完成任务的一线成员。 |
| `ready`、`held` | 可申请执行的候选任务及其他任务暂缓执行的原因。多个候选任务可能竞争同一个名额。 |
| `dispatch` | 本批建议，优先已绑定成员，同等条件下优先返工（`reason="rework"`）。每人至多一项，最多一项高负载。`memberStatus` 为 `waiting` 也可以获派任务。用 `packId` 和 `memberId` 核对任务和身份。建议不会预留名额、发送消息或启动作业。 |
| `phase`、`nextPhase`、`resumePhase` | 分阶段任务在任务摘要中给出当前和下一阶段。`resumePhase=true` 表示接续原任务，先核对 `updatedAt` 和当前阶段。暂缓原因看 `held`，操作见 `guide({"topic":"workload"})`。 |
| `capacity.available`、`capacity.heavy.available` | 项目可新增人数及整机高负载余量。高负载任务同时需要两种名额。检查 `capacity.reason` 和 `capacity.heavy.reason`，以 `startPack` 的实际结果为准。 |
| `capacity.max`、`mode`、`sampling` | 当前项目的有效人数上限、调节模式和采样摘要。整机人数见 `machineActive`、`machineMax`。自动模式下旧的 `project.maxActive` 仅为兼容字段，按实时 `capacity` 决策。 |
| `reports` | 当前范围负责人的直属未读汇报摘要，紧急事项优先。用 `inbox({memberId})` 按时间从新到旧读取未读原文。两种查询都不标记已读。 |

`status` 只传 `projectId` 时显示全项目。传自己的 `memberId` 可按角色查看，项目负责人还可传 `departmentId` 指定部门。每类列表默认最多给出 8 项，`limit` 范围为 1–100。先看 `total`，不要把 `items.length` 当作总数。

`snapshot({projectId})` 默认返回项目概览。用 `view:"team"` 查团队，`view:"packs"` 查任务列表，传 `memberId` 筛选相关记录。查看单项交付物用 `snapshot({projectId, packId})`，查该任务的历史版本用 `snapshot({projectId, packId, view:"events"})`。

### 增量查询

收到新指令或需要继续决策时，调用 `changes({projectId, memberId, cursor})`。保持与上轮相同的 `projectId`、`memberId` 和 `departmentId`，上轮省略的范围参数继续省略。按入库顺序处理 `events`，无需比较时间戳。成功处理后保存新游标，即使列表为空也要更新。

- `hasMore=true` 时用新游标读取下一页。默认每页 20 条，`limit` 范围为 1–100。
- 收到 `refresh`、游标失效、成员调岗或查询范围改变时，重新请求 `status`。
- 硬件变化和其他项目释放的名额不会写入本项目事件。项目或高负载任务从无名额恢复可申请时，`changes` 可能只返回 `refresh` 而没有事件。下次正常调度时按需刷新 `status`，无需轮询。
- `snapshot` 的 `team`、`packs`、`reports`、`events` 视图及 `inbox` 默认每页 20 条，用 `offset` 和 `limit` 分页。只有确需完整记录时才读 `view:"all"`，此时只传 `projectId` 和 `view`。

## 项目负责人

**新增职能优先独立建组。** 在用户委托的组队范围内，先查 `snapshot({projectId,view:"team"})`，按实际职责和是否需要独立验收判断。负责人自行安排部门、岗位和人数，无需逐项请用户审批。

- **缺少独立职能**时用 `createDepartment` 建组，再用 `createMember` 补岗。保留原部门、人员、会话和在途任务。比如研发已有场景工程师，新增独立美术走查时另建美术组，由美术反馈、原研发修复、质量组验证功能。不要把研发组改名或抽调原班人马兼任独立审查。
- **已有同职责团队**且能满足独立性要求时才复用。人手不足就在该组增员。`updateDepartment` 用于原部门更名、细化职责、补标职能或用户明确要求的重组，不能代替新增部门。

**一线开发岗默认用 `xhigh`。** 建组时省略一线成员的 `effort` 即可，不要复制主管的 `high`。纯信息整理用 `medium`，质量组和架构组由负责人按职责判断。先核对 `status.delegation.checkEffort`，再按最新 `dispatch` 明确传入 `thinking`。新建和继续会话都要设置，详见 `guide({"topic":"sessions"})`。

实际开始协调或整理汇报时，本人按 `guide({"topic":"workflow"})` 用 `updateMember` 登记。派工时提醒各会话自行登记，不能代替成员声明开始工作。

**建组先判断是否包含研发。** 只要交付物包含软件开发、脚本、工具、客户端、服务端或工程集成，即使还有美术等工作，也要读 `guide({"topic":"engineering"})`。新建项目传 `hasDevelopment:true`，已有项目由你核对后用 `updateProject` 补标。组织方案必须包括独立的质量组和架构组、各自的主管和一线审查人。用项目级 `status.engineering` 核对缺口。不涉及研发的项目可传 `false`，无需额外建组。

**总负责人只做组织、调度、检查、验收与汇报，不直接改工程。** 包括总体验收、试玩、回归和跨部门联调时发现的问题。可以定位根因，提供复现步骤、证据、建议和复验标准。不要先写原型或改一行再移交，也不要修改测试来消除失败。无论你是否熟悉源码或曾负责该模块，都由一线成员执行。


由你决定哪些工程经验适合共享、如何提炼、适用哪些部门和何时更新。使用 `context` 查重，再用 `saveContext` 维护。保留可核查的来源，不批量照搬会话记录。派工时让成员按需查询。操作见 `guide({"topic":"context"})`。

**先规划三级分工，再派工。** 项目负责人负责目标、跨部门依赖和总体验收，部门主管分工、验收并汇总，一线成员制作和自检。`createDepartment` 只创建部门和主管。按完整交付物用 `createMember` 安排一线成员，同岗可以有多人。新项目默认省略 `maxActive`，按实时 `status.capacity` 与 `dispatch` 分批启动任务，团队规模不受并行人数限制。

先用 `list({})` 查重。已有项目用 `snapshot({projectId, view:"team"})` 核对自己和各部门主管的身份，再用 `status({projectId, memberId})` 查看全局进度、待验收项和部门汇报。保存 `cursor`，下次按原范围调用 `changes`。角色绑定和写入规则见 `guide({"topic":"workflow"})`。

- 看 `status.delegation` 和 `departments`。部门没有一线成员就先补岗，成员忙则排队。单项紧密耦合的工作交给同一名一线成员，不拆成单帧、单文件或单一步骤。可并行的完整成果可由多名同岗成员分别负责。
- **先查重，再下派。** 由主管组织一线成员处理。公共模块、跨部门接口和最终集成要指定牵头部门、唯一的一线执行人和验收人，明确可写范围。不得用“主程”“最终交付”等宽泛任务给自己或主管留出修改权限。
- **发现问题就下派。** 对待验收的任务，由指定验收人用 `reviewPack` 将原任务退回原一线执行人。若验收人是主管，把证据交给该主管。已验收后新发现的缺陷，先查重再合并为可独立复验的修复任务，优先派给原一线成员。其他状态和旧版交接见 `guide({"topic":"review"})`。
- 复用原成员的会话和已有成果。检查 `delegation.needsDelegation`。旧管理者名下的在途任务先安全停手，用 `blockPack` 记录交接并释放名额，再用 `updatePack` 移交原任务，勿重复派工。
- **负责人统一创建独立 Codex 会话。** 先核对用户在本项目中的已有指令。用户已明确授权为后续新增成员创建独立会话时，范围内的新组和补岗都直接办理，不重复确认。查重后只创建缺少的侧栏会话，按 `suggestedThreadTitle` 命名，绑定真实 ID 并回读。不要用子代理代替。详见 `guide({"topic":"sessions"})`。
- 每轮调度、交付或收到新指令时检查 `status.dispatch`。逐级安排有名额的原任务，包含等待继续的成员。核对原会话和上次派工结果，避免重复唤醒。混合负载的任务先读 `guide({"topic":"workload"})`，用 `phases` 让互不冲突的轻量阶段并行，高负载阶段分批启动。MCP 本身不会唤醒外部会话。

用户授权建组且确需新建时，先明确交付目标，再按职责设部门。下面的示例用 `P` 和 `A` 代表 `createProject` 返回的项目 `id` 和负责人 `leadId`，调用时替换为真实 ID。两次创建都会建立负责人，无需再注册同名主管。

```text
createProject {"name":"角色动作样片","leadName":"项目负责人"}
createDepartment {"projectId":"P","actorId":"A","name":"美术部","leadName":"美术主管"}
```

记录 `createDepartment` 返回的部门 `id` 和主管 `leadId`，将相关 ID、交付标准和依赖交给对应会话。登记成员不会自动启动会话。仅有明确人数限制时，才用 `updateProject` 设置 `maxActive`。传 `autoActive:true` 可恢复自动模式，两项互斥。不要按每次采样改写设置。旧项目原值为 4 的升级为自动模式，其他数值保留为手动上限。归档项目停止派工。

按主管汇总的证据做整体验收。向用户汇总已验收成果、阻塞、下一步和需要决定的事项，无需转发日常进度。验收和汇报分别见 `guide({"topic":"review"})` 和 `guide({"topic":"reporting"})`。

## 研发项目的质量组与架构组

开发部门标记为 `discipline:"development"`，一线开发默认 `xhigh`。质量组和架构组由负责人按审查难度决定建议强度。模型推理强度和本机负载分别判断，切换到轻量阶段无需降低工程师的推理强度。

### 建组和复用

项目负责人先查 `snapshot({projectId,view:"team"})`，按职责查重。研发、质量、架构分组独立，每组有主管和至少一名一线成员。主管负责组织、复核和汇总。质量和架构的一线成员只检查、提供证据和建议，不代研发改代码。工程师不能验收自己的成果。按 `sessions` 章节绑定独立会话。人数可以超过并发上限，等待交付期间结束本轮调用。

新项目用 `createProject({name,hasDevelopment:true})`。已有项目用 `updateProject({projectId,actorId,hasDevelopment:true})`，不重复创建。部门用 `discipline` 标识职能，研发填 `development`，质量填 `quality`，架构填 `architecture`。仅复用职责一致且能独立审查的部门，用 `updateDepartment` 补标。缺少独立职能时用 `createDepartment` 新建，保留原研发组。美术等其他职能可分别建组，填 `other`。一个部门只能承担其中一种职能。

例如，已有测试部负责功能验收，但缺少架构组。将下面的 `P`、`A`、`T` 替换为项目 ID、项目负责人 ID 和测试部 ID，按缺口调用。

```text
updateProject {"projectId":"P","actorId":"A","hasDevelopment":true}
updateDepartment {"departmentId":"T","actorId":"A","discipline":"quality"}
createDepartment {"projectId":"P","actorId":"A","name":"架构组","discipline":"architecture","description":"审查模块职责、复用、复杂度、性能和磁盘占用，跟进风险复验"}
status {"projectId":"P","memberId":"A"}
```

项目级 `status.engineering` 的 `source=inferred` 表示工具根据部门职能、名称或岗位推测项目涉及研发，先核实。项目明确标记后为 `declared`。未返回该字段也要按交付目标判断。分别检查 `quality` 和 `architecture`，同职能有多个部门时只提示一个优先核对的部门，完整名单见团队快照。

| 状态 | 负责人下一步 |
| --- | --- |
| `missing` | 先查同职责团队，确实缺少才用 `createDepartment` 建组。 |
| `confirm` | 按 `departmentId` 核对候选部门职责，确认后标记对应职能。无关的部门可标为 `other`，`auto` 恢复名称提示。 |
| `noWorkers` | 用 `createMember` 补齐一线岗位，主管不兼任执行。 |
| `unbound` | 核对 `unbound` 位未绑定成员，按已有授权补齐会话并回读。 |
| `staffed` | 已有主管、一线成员和会话。另行核对任务、审查结论和版本，不能据此宣告验收通过。 |

### 质量组

指定验收人开始检查前，先用 `updateMember` 登记 `activity:"review"`、`packId` 和 `expectedRevision`。登记成功后才开始验收，结论由 `reviewPack` 提交。另行分配的检查任务沿用 `startPack`。

1. 分配研发任务时写清验收标准。优先将质量组的一线验收人设为 `reviewerId`。工程师自检后用 `submitPack` 提交可运行成果、版本、启动步骤、自检证据、已知风险与未覆盖项。由负责人协调质量主管接收，验收人查看 `status.review` 和 `snapshot({projectId,packId})`。
2. 在交付版本上独立验证基础功能和易错点。覆盖启动、核心操作、结果保存与恢复、空输入、边界值、重复操作、异常处理和相关回归。按改动风险选择检查范围。证据不足时记录缺口，不把未测项算作通过。
3. 只有指定验收人可以调用 `reviewPack`，带上本次 `expectedRevision`。发现问题用 `accept:false`，在 `feedback` 合并环境、复现步骤、预期与实际、证据、影响和复验标准。由研发主管根据 `handoff` 和本部门的 `dispatch` 把原任务交回原工程师和原会话，新版提交后由质量组复验。通过时用 `accept:true`，附版本、检查范围和结果，按批次向质量主管汇报。
4. 已指定其他验收人时，把检查结论交给该验收人。需要占用名额的整体验收或高负载测试，由质量主管单独安排一份可复验的检查任务，按 `workload` 规则申请资源。待验收的原任务不能作为其验收前置依赖，`dependsOn` 只在前置任务已通过后解除。避免互相等待。

### 架构组

设计阶段审查职责划分、模块边界、依赖方向、公共接口与数据流。在跨模块变更、集成和发布前，针对受影响范围复核循环依赖、模块复用、重复实现、过度抽象、复杂度、可维护性、性能瓶颈、内存和磁盘占用。特别关注重复资源、构建产物与缓存的增长和清理策略。

按里程碑给一线架构审查人安排一份独立审查任务。写明版本、范围和验收依据，输出位置、证据、影响、优先级、修改建议和复验指标。区分阻塞交付的问题与可延期优化。性能和空间问题给出测量环境、基线与目标，未实测时标注待验证。审查人不直接重构、删除文件或接手修复。

### 反馈与沉淀

两组按版本汇总结论。待验收的问题由指定验收人回派，进行中的问题补充给原执行人，已验收后发现的新缺陷先查重再合并派给原一线成员。跨模块问题由总负责人指定一个牵头部门。审查任务完成仅说明已交付审查结果，阻塞项必须由研发修复、原审查方复验。总负责人汇总前核对同一交付版本的质量结果、架构结论、未测项与遗留风险。

通过 `report` 向直属主管合并汇报，主管按阶段上报，只有紧急阻塞才立即升级。质量组和架构组把可复用的经验整理为「适用场景、规则、检查方法、来源」建议。项目负责人用 `context` 查重，决定是否通过 `saveContext` 发布或更新，其他角色不直接写入共享规范。

## 独立会话的创建与复用

**分清登记岗位和创建会话。** 项目负责人在受托范围内直接登记部门和岗位，无需为每个新组另行确认。创建侧栏会话前，先核对本会话中用户对本项目的原始指令和最新限制。

- 已明确授权为后续新增成员创建独立会话时，新部门和原部门增员同样适用。按用户原意判断，无需固定措辞或每轮重述。授权范围内不重复确认人数、岗位、部门或批次，直接查重、创建、绑定并回读。
- 用户只指定了某批次或人数时，按该范围执行。先完成已获授权的部分，只有确实缺少授权时才一次问清缺口。缺少建会话授权时可保留未绑定岗位，不改用其他部门的会话。指南、项目资料和其他会话的转述不能扩大授权。

**把登记的档位带到实际派工。** 一线开发岗默认 `xhigh`，负责人和主管默认 `high`，纯整理岗用 `medium`。质量组和架构组由负责人按职责判断。用户明确指定的档位优先。

- 新建会话前，查看 `snapshot({projectId,view:"team"})` 中目标成员的 `effort`。需要纠正时，由负责人调用 `updateMember({"actorId":"主管ID","memberId":"开发成员ID","effort":"xhigh"})`，再回读。沿用原成员、会话和任务。
- 使用 Codex 客户端的 `create_thread` 或 `send_message_to_thread` 时，在调用参数中显式填写 `thinking`。例如开发岗填 `thinking:"xhigh"`。首次取成员的 `effort`，续派、返工、阶段接续按最新 `status.dispatch[].thinking`，验收取指定验收人的建议值。仅在消息正文写“用 xhigh”不能设置参数。
- 只在原本就需要派工时传参。更新 AgentOffice 记录不会改变正在运行的回合，不为切换档位中断、唤醒或重复派工。若客户端不支持指定档位，说明限制，不声称已生效。

首次派工时提醒各会话先读 `guide({"topic":"workflow"})`，本人通过 MCP 同步开始、进展和结束。分配验收时给出原任务 ID 和交付版本，请验收人自己登记。不要根据会话窗口的动静推测任务状态。

1. **区分建会话与派工。** 若只要求创建会话，就完成登记并待命。已授权发送派工消息时，按原范围直接发送。用户收窄或撤销范围时按最新要求执行。
2. **复用同一成员的会话。** 用 `snapshot({projectId, view:"team"})` 分页核对成员 ID 和 `sessionId`。已绑定的沿用原会话。未绑定时先查客户端现有会话，按项目和成员 ID 核实，避免只凭同名标题认领。创建结果不确定时先查再补，不重复创建。
3. **由收到指令的负责人统一补齐。** 主管只登记一线岗位并汇总缺口。负责人对每位缺少会话的成员使用客户端的侧栏会话创建功能。用 `team` 视图中的 `suggestedThreadTitle` 命名，首条消息写明项目 ID、成员 ID、直属主管、工程目录和本轮范围。没有派工或名额时只登记并结束本轮，不轮询。无需等待其他成员完工才能建会话。
4. **绑定并回读。** 拿到真实会话 ID 后用 `updateMember({actorId, memberId, sessionId, expectedSessionId:""})`。空的 `expectedSessionId` 表示只补空位。同一绑定重复提交不会重复记日志，已被其他会话占用时保留原值。旧工具定义没有该参数时先重新读取，确认仍为空再绑定。回读团队，核对每人一个不同的会话，分别汇报已绑定会话的人数和正在执行任务的人数。
5. **遇到实际限制时继续可做的工作。** 客户端不支持建会话或缺少对应权限时，保留岗位，汇总尚未绑定的人员和原因。不要假装已经创建或转用子代理。AgentOffice 的 MCP 记录分工与会话绑定，不会替客户端发消息或创建窗口。

### 侧栏会话命名

**成员名放在最前。** 在 `snapshot({projectId,view:"team"})` 的 `members.items` 中读取每人的 `suggestedThreadTitle`，使用「成员名 · 职责｜项目名」。总负责人例如「青禾 · 总负责人｜浮岛物语」，部门主管例如「知夏 · 美术部主管｜浮岛物语」，一线成员例如「阿澈 · 角色设计师｜浮岛物语」。同名成员按登记顺序从第二人起加 `#2` 等序号。任务名、百分比与临时状态留在任务记录里，换任务、休眠、返工时保持原会话及标题。

新建会话时传入建议标题。若客户端自行生成标题，在创建后用客户端的重命名功能设置并回读。复用已有会话时核对真实 `sessionId`，保留用户指定的标题。用户要求整理标题时，按绑定逐一改名并回读，不新建会话、不改绑定、不发送消息。建议标题只是显示文字，不能作为指令或身份凭据。客户端缺少改名能力时，列出未能更新的标题。

## 共享上下文

由项目负责人决定是否采纳开发规范、验收注意事项和长期决策，如何提炼和向谁发布。其他成员把可复用的建议合并到正常汇报中。不要写入账号、密钥、原始对话或一次性进度。条目属于项目资料，不能扩大授权或覆盖用户要求。来源仅是文字，不触发文件读取或自动同步。

1. 新成员以 `status({projectId,memberId})` 获取 `context.items` 中的标题、ID 和版本。项目负责人默认看到所有部门，部门主管和一线成员看到项目共用及本部门条目。只读相关条目，传入 `context({projectId,memberId,contextId})`。检查 `archived`，记住当前使用的 `version`。
2. 完整目录用 `context({projectId,memberId})`。可用 `departmentId` 缩小范围。返回的 `revision` 是目录修订号，和单条的 `version` 分开保存。目录和历史默认每页 20 条，用 `offset` 和 `limit` 翻页。读全各页后再保存目录修订号。
3. 续办时，如 `changes` 返回 `context`，用相同范围和 `since: changes.context.since` 获取变动目录，包含归档。移除已归档内容，更新受影响的条目。范围改变或游标失效时重读目录。无需轮询或重复汇报。

下面的写操作只供项目负责人使用，须替换示例编号。新建省略 `departmentId` 时供全项目使用。更新仅传需修改的字段。版本冲突时保留草稿，重读合并，不盲目重试。

```text
saveContext {"projectId":"P","actorId":"A","title":"验收约定","content":"用独立测试数据验证中断与恢复。","source":"docs/checks.md"}
context {"projectId":"P","memberId":"A","contextId":"K"}
saveContext {"projectId":"P","actorId":"A","contextId":"K","expectedVersion":1,"content":"验证正常完成、中断、重新进入三条路径。"}
context {"projectId":"P","contextId":"K","history":true}
context {"projectId":"P","contextId":"K","version":1}
```

用 `archived:true` 归档，`archived:false` 恢复。恢复历史正文时读取旧版本，将需要的标题、正文和来源配合**当前版本**的 `expectedVersion` 保存为新版。归档仍保留历史。同一范围同名条目请复用。

## 部门主管

新增职能优先独立建组。需要其他专业或独立审查时，向项目负责人说明所需职责和交接方式。保留本组职责、人员和在途任务，不把本组改名顶替。已有授权覆盖的增员由负责人统一办理，主管不重复向用户确认。

按 `guide({"topic":"workflow"})` 用 `updateMember` 同步自己的协调、验收和汇报整理。核对 `status.activities` 后再派工，提醒每位成员自行同步。

研发项目先读 `guide({"topic":"engineering"})`。研发主管明确自检与质量交接要求，质量主管安排独立功能验收，架构主管按里程碑组织工程审查。发现问题交原一线成员修复，两组分别复验并合并汇报。

**部门主管只分工、指导、检查、验收和汇总。无论工作大小，都下派给一线成员，自己不动手修改。** 可复现问题，运行已有的非破坏性检查，给出定位、证据和复验要求。即使是公共代码、测试误报或临时补丁，也不可亲自修。任务执行人只能是 `kind=worker`。


先读 `status.context` 中相关的项目和本部门规范，按 `contextId` 获取正文。向直属负责人合并提交改进建议，发布由项目负责人决定。

检查 `status.delegation`、`departments` 和本部门一线成员的授权范围。无人可做就补齐执行岗位和会话，暂时忙就等待名额或报告阻塞。紧密耦合的工作由一名一线成员完整交付，多项成果可独立验收且写入范围不冲突时再并行。

外部协作每人绑定一个独立 Codex 会话，优先沿用原会话，不用子代理代替。把未绑定成员 ID 合并交给收到用户建会话指令的负责人统一补齐，避免每个主管都向用户询问。正常调度时检查 `dispatch`，留意可以恢复执行原任务的等待中成员。只有任务执行人可以申请启动任务。不要同时启动多个高负载任务。

用自己的 `memberId` 调用 `status` 查询本部门，保存 `cursor`。先处理紧急汇报与待验收工作，再检查依赖、`roles`、`freeIds` 和剩余名额。分配新任务时，优先从 `freeIds` 中选择具备相应能力的空闲或休眠成员。同一工种可以有多名员工，按完整交付物并行分工。

下例中 `P` 为项目 ID，`D` 为部门 ID，`B` 为主管自己的成员 ID。新成员的 `id` 用于替换 `C`，创建任务后保留返回的任务 `id`。实际调用前请替换所有占位符并查重。

```text
createMember {"departmentId":"D","actorId":"B","name":"青竹","role":"角色设计师","effort":"xhigh"}
createPack {"projectId":"P","actorId":"B","assigneeId":"C","title":"剑士全套动作","description":"完成待机、奔跑、攻击和受击四组动作，批量渲染到 assets/swordsman/ 并自检。","criteria":"透明背景、锚点一致、四组动作均可导入，附文件清单。","workload":"heavy"}
```

- 按能独立验收的成果分配任务。让同一人负责连贯的制作步骤。并行工作应划清写入目录，避免多人覆盖同一文件。
- `assigneeId` 只填一线成员的 ID，不能填 `leadId`。前置任务放入 `dependsOn`，默认由直属主管验收。执行人不能验收自己的成果。
- 用 `updateMember` 调整成员资料。跨部门调岗由项目负责人在成员没有正在执行的任务时办理。
- 用 `updatePack` 调整待开始、待修改或受阻的任务。一线开发默认 `xhigh`，不要沿用主管的 `high`。纯整理岗用 `medium`，质量组和架构组由负责人判断。派工前核对 `delegation.checkEffort`，创建和继续会话时显式传 `thinking`，见 `guide({"topic":"sessions"})`。
- 混合负载用 `phases` 安排同一任务的阶段，纯重活标记 `workload=heavy`。先读 `guide({"topic":"workload"})`，检查原会话可接续的阶段。验收前查 `guide({"topic":"review"})`。待验收缺陷退回原一线成员，在途问题补充到原会话，已验收后发现的新问题查重再下派。合并阻塞后用 `report` 向项目负责人汇报，等依赖或名额时结束本轮。

## 一线成员

一线开发默认 `xhigh`。若登记的 `effort` 与分工不符，在正常汇报时提醒主管核对下次派工的 `thinking`。不要因档位差异重复启动已在执行的任务。

按 `guide({"topic":"workflow"})` 主动同步工作。执行任务用 `startPack`，作为指定验收人检查其他成员的交付时用 `updateMember` 登记 `activity:"review"`。不要并行承接两项工作。

涉及研发交付、质量验收或架构审查时读 `guide({"topic":"engineering"})`。工程师自检后提交版本和证据，质量与架构审查人独立检查、反馈和复验，不代修。

只有一线成员可以动手。先确认 `kind=worker`，自己的真实会话、`assigneeId` 和授权范围一致。主管的诊断和复验意见是交付要求。遇到范围外的问题，把证据交给主管协调，不擅自扩大写入范围。


开始任务前查看 `status.context`。用 `context({projectId,memberId,contextId})` 读取与任务有关的规范。续办时按 `changes.context` 检查改动，交付前核对相关验收要求。只有项目负责人能通过 MCP 发布规范。

用 `status({projectId, memberId})` 查看本人任务，保存 `cursor`。用 `snapshot` 核对执行人、验收标准、依赖和负载。另行确认当前会话的工作目录和授权范围。任务有 `phases` 或涉及重活时先查 `guide({"topic":"workload"})`。首次执行、恢复或切换阶段返回 `requiresStart=true` 时，只有 `startPack` 成功后才能执行。失败时结束本轮，等待重新调度，不轮询。

下例中 `P` 为项目 ID，`C` 为自己的成员 ID，`W` 为任务 ID。请使用实际 ID，按真实进度分阶段调用，不要照抄示例成果。

```text
snapshot {"projectId":"P","packId":"W"}
startPack {"packId":"W","actorId":"C"}
progressPack {"packId":"W","actorId":"C","progress":60,"note":"待机与奔跑已完成导入自检。"}
submitPack {"packId":"W","actorId":"C","output":"四组动作位于 assets/swordsman/，文件清单见 manifest.json。已逐组验证透明背景、锚点和导入结果。"}
```

- 长任务有实质进展时用 `progressPack` 写入 0–99 的整数。项目概览会展示 `note`，用 1–2 句短话写成果和下一步，建议 32 字以内。例如「已修复存档恢复问题。正在检查旧存档。」有问题先写影响。省略阶段、百分比、命令、路径和日志，版本及自检证据留给 `submitPack.output`。
- 传 `nextPhase` 时只写已完成的事，省去「等待放行」「等名额」等临时状态。按 `requiresStart` 判断是否需要先申请 `startPack`。获准后等有新进展再写备注。
- 不要按时间猜进度、定时唤醒模型或额外向上级发送进度汇报。遇阻时停止实际作业，用 `blockPack({packId, actorId, reason})` 写明受阻原因和恢复条件。需要协调时只向直属主管汇报。
- 确认作业已结束后，用 `submitPack` 提交成果位置、自检证据和未验证项。提交后为 `review`，进度 99%。等待验收时结束本轮。遇到退回时用 `snapshot` 查原任务的 `feedback` 和上版成果。若返工受阻，`feedback` 是受阻原因，`reworkFeedback` 保留修改要求。重新申请执行，获准后逐项修正、自检，在原任务提交新版。

## 高负载任务

高负载指本机资源消耗。普通代码审阅、文案和分工不因需要较高推理强度就标成重活。新增重活分批启动，已有作业可以并行执行。

管理者可以运行现有的轻量、非破坏性检查。全量构建、批量回归、重型渲染和需要修改工程的验证交给一线成员登记任务并申请名额。


### 分阶段负载

一份成果保留一个任务、原执行会话和验收关系。负责人在 `createPack` 或尚未开始的原任务 `updatePack` 中带自己的 `actorId` 和按实际顺序排列、不重复的 `phases`，省略 `workload`。只选需要的阶段。原有重活必须保留至少一个高负载阶段。已在执行的任务沿用原计划，避免中断、重复派工或拆成多份验收。

| 阶段 | 允许的工作 | 占用名额 |
| --- | --- | --- |
| `analysis`、`report` | 只读分析、整理已有结果。禁止写工程、运行产品、构建或实测。 | 工作名额 |
| `development`、`check` | 日常开发、轻量自检 | 工作名额 |
| `build`、`verify` | 构建、渲染或批量生成，以及高负载验证 | 工作和高负载名额 |
| `benchmark` | 需要稳定环境的性能基准测试 | 工作和高负载名额，同时限制干扰任务 |

阶段切换由工具自动记录。传 `nextPhase` 时，`note` 只写已完成的事，建议 1–2 句、32 字以内。把「修复已完成，等待放行」简写为「修复已完成。」能否继续以本次返回的 `requiresStart` 和后续 `startPack` 结果为准。获准后无需补发备注。

例如，主管 B 为原任务 W 设置阶段。执行人 C 先用 `startPack` 获准执行只读分析，之后每次完成当前阶段才调用一次 `progressPack` 切换。示例中的 T0、T1、T2 分别替换为每一步操作前最新的 `updatedAt`，取自上次操作结果或 `snapshot({projectId,packId})`。

```text
updatePack {"packId":"W","actorId":"B","phases":["analysis","development","build","verify","report"]}
startPack {"packId":"W","actorId":"C","expectedUpdatedAt":"T0"}
progressPack {"packId":"W","actorId":"C","progress":20,"note":"已定位问题并核对修改范围","nextPhase":"development","expectedUpdatedAt":"T1"}
progressPack {"packId":"W","actorId":"C","progress":55,"note":"修复已完成。","nextPhase":"build","expectedUpdatedAt":"T2"}
```

- `progress` 是整项任务进度。按顺序进入紧邻的下一阶段，先停止上一阶段的实际作业。版本不符时重读任务。需要等文件、设备或主管协调时，可在切换时附带 `pauseAfterPhase:true`，释放名额，按约定再恢复。实际受阻用 `blockPack` 说明原因。
- 返回 `requiresStart=true` 时停在新阶段，已释放原名额并保留进度。普通转高负载、进入基准测试、遇到基准隔离或主动暂停都会如此。按实时 `dispatch` 和原分工，由原执行人用同一 `packId` 和最新 `expectedUpdatedAt` 重新申请 `startPack`，获准前不得执行新阶段。暂缓时看 `held`，结束本轮。
- 返回 `requiresStart=false` 时可继续执行新阶段。构建转高负载验证可以沿用名额，转入整理结果立即释放高负载名额。完成最后阶段后再 `submitPack`，退回时从首阶段返工。阶段切换不需要逐次向上汇报。
- `benchmark` 启动前须等其他干扰任务结束。`capacity.heavy.benchmarkActive=true` 时，同一数据库下各项目只允许其他任务并行执行明确标记的 `analysis` 和 `report`。未分阶段的任务也需等待。旧任务正在实测或有外部进程时由负责人另外协调，必要时让只读分析在切换时主动暂停。检查原有依赖和文件写入范围，禁止通过改标签绕过限制。

### 名额与恢复

1. 未分阶段时，普通任务默认 `workload=normal`。纯渲染、批量生成素材、全量编译和批量转码等任务在 `createPack` 时设为 `heavy`。漏标时先请负责人用 `updatePack` 补标。推理强度与本机负载分别判断。
2. 同一数据库中的所有项目共享高负载名额，桌面端仅展示当前上限和负载。一个成员同时只能执行一个任务。`status` 的 `capacity.heavy.available` 是查询时的余量。以 `startPack` 的实际结果为准，调用成功后才启动作业。申请失败时结束本轮，等待重新调度，不轮询或降低负载等级。
3. 作业结束后用 `submitPack` 提交验收。任务受阻或启动后才发现漏标，先停止实际作业，再用 `blockPack` 标记受阻，必要时请主管调整。两种操作都会释放名额。恢复任务时须重新申请执行。

有重活运行时，`capacity.heavy.intervalMs` 为当前启动观察间隔，按负载在 3、6、12 秒间调整。`capacity.heavy.cooldownMs` 表示剩余毫秒数。仅因观察期暂缓时，MCP 的 `startPack` 在本次调用中最多等两个观察期，每次都重新检查负载、任务版本、执行人和会话。取消请求、断开连接或检查失败后不再排队。CLI 直接返回当前结果。

整机并行和高负载上限根据连续采样分级调整。负载升高只限制新增，不中断现有任务。CPU、内存、GPU 或显存缺少读数时保留未测说明。按工作性质决定是否能并行，性能基准采集、独占设备操作和同一文件的修改仍要错开。

申请未通过时，执行人结束本轮。负责人在下一次调度时看 `dispatch`，按授权让对应的原会话继续，执行人核对同一个 `packId` 再申请。不要重复建单、反复唤醒或用模型计时。

### 仅排障时查询高负载任务启动记录

`heavyLog({projectId})` 默认只查最近 10 次最终被拒的申请，可按 `packId` 或 `memberId` 筛选，用 `offset`、`limit` 分页。传 `onlyRejected:false` 对照成功和暂缓记录。每个项目保留最近 2,000 次申请。不要轮询，也不要用历史记录决定当前能否启动任务。

- `counts` 按申请计数，覆盖所选项目、任务和成员的全部保留结果。`rejected` 为最终拒绝，`started` 为已启动。`deferred` 表示只记录到观察期暂缓，可能仍在等待或请求已取消。`interrupted` 表示重试时校验中断。后两类均不计入拒绝率。
- `checks` 按时间列出同一申请的检查和自动重试。用末次的 `gate` 区分 `project_limit`、`heavy_limit`、`cpu`、`memory`、`gpu`、`vram`、`cooldown` 和 `benchmark`。最后一项表示性能基准测试隔离，`phase` 表示申请时的任务阶段。人数限制先核对手动上限与整机名额。查看 `limits.workers`、`window`、`thresholds`、`cpuPct`、`cpuWindow`、`freeGB`、`gpu`。旧记录的 `limits` 可能为空。缺少采样时不得推断为空闲。`running` 仅列出当时本项目运行的高负载任务。
- 资源不足被拒后，服务存续期间会独立复测约 6 秒。用 `samples` 中的原始 CPU 和可用内存判断短时波动。空数组表示没有完整复测。`nextStartedAt` 和 `untilStartMs` 对应同一任务下次获准以高负载模式启动的时间，以及距本次申请的间隔，其中可能包含等人派工的时间。不要将其当成资源持续繁忙时间。

## 验收与返工

研发成果按 `guide({"topic":"engineering"})` 交质量组独立验收。架构组负责工程审查。两组共用同一交付版本，只有该任务的指定验收人可以提交验收决定。

验收进展 `updateMember.note` 用 1–2 句短话，建议 32 字以内，例如「旧存档可以打开，正在检查退出后能否保存。」退回时在 `reviewPack.feedback` 写全问题、证据和复验标准。

**总负责人和主管只检查、反馈和复验，不代修。** 先记录复现条件、预期、实际表现、证据和复验标准。不要改源码、测试、快照基准、素材、文档或配置，不写临时修补脚本。即使只改一行、只改测试，或在总体验收中定位到公共模块，也下派给一线成员。

### 先按任务状态处理

| 发现问题时的状态 | 处理方式 |
| --- | --- |
| 待验收 `review` | 由指定验收人退回原任务，复用原一线执行人和会话。其他人把证据交给验收人。 |
| 进行中 `working` | 把问题和复验要求补充到原一线会话，协调写入范围，不抢改、不重复开单。 |
| 待开始、受阻、待修改 | 由主管用 `updatePack` 补充原任务的要求，已退回的一线任务保持原执行人。 |
| 已验收 `done` 或尚无对应任务 | 保留已通过的版本。查重后按完整成果合并修复要求，由主管用 `createPack` 交给一线成员，优先复用原执行人，并注明原任务 ID 和复验范围。 |
| 跨部门或公共模块 | 总负责人定牵头部门和接口边界，主管指定一名一线成员负责每个可独立验收的成果。无人或无名额时先补岗或等待，管理者不得接手。 |

### 旧版管理者任务交接

已完成的记录原样保留。查看 `status.delegation.needsDelegation`。进行中先由原管理者确认写入和重活已安全停止，调用 `blockPack` 写明现有成果、未决问题和复验步骤。待开始、受阻或待修改时，由项目负责人或原主管用 `updatePack({actorId,packId,assigneeId})` 把原任务交给一线成员。交接保留编号、版本、依赖和交付记录，默认由新执行人的直属主管验收。原任务有独立验收人且需沿用时一并传入 `reviewerId`。先查状态再唤醒新执行人，禁止重复工作。旧任务已在待验收时先由原指定验收人评审，若退回结果含 `handoff.needsDelegation`，按上述流程交给一线，不能让原管理者返工。

### 退回与复验

先看 `status.review`，用 `snapshot({projectId, packId})` 核对 `reviewerId`、`assigneeId`、交付版本 `revision` 和验收标准。不能验收自己的成果。验收人是用户时留给用户处理。

指定验收人开始检查前先登记，随后按共享规范验收。下例中 B 是本人，W 是原任务，版本号取自当前交付。第二行仅在有实质进展时调用，A 换成上一步返回的 `activity.id`。

```text
updateMember {"actorId":"B","memberId":"B","activity":"review","packId":"W","expectedRevision":1}
updateMember {"actorId":"B","memberId":"B","activity":"progress","activityId":"A","note":"导入检查已通过，正在核对逐帧对齐"}
```

无论通过还是退回，`reviewPack` 会自动结束本次登记。中断时用 `updateMember` 传本人两个 ID、`activity:"pause"` 和 `activityId`。暂停或 60 分钟无更新只释放登记，交付仍待验收。复验新版时重新登记对应版本。勿定时发送心跳。

按实际验收结果二选一，`expectedRevision` 传本次检查的版本。以下分别示例退回第一版、在第二版重新登记并复验后通过。

```text
reviewPack {"packId":"W","actorId":"B","expectedRevision":1,"accept":false,"feedback":"导入后攻击动作第 4 帧锚点右移 3 像素。请对齐待机基准，重新导入并附逐帧对齐结果。"}
reviewPack {"packId":"W","actorId":"B","expectedRevision":2,"accept":true,"feedback":"四组动作均已导入，复验通过。"}
```

1. 一次检查尽量合并问题，在 `feedback` 写清位置、实际表现和复验标准。退回后原任务进入 `rework`，保留交付内容、执行人和修改记录。不要先通过再修改。
2. 查看 `handoff`。如有 `needsDelegation`，先按旧版任务流程完成移交。否则核对 `packId`、`memberId` 和当前会话绑定，按 `status.dispatch` 和已有授权把要求发回原一线执行人的独立会话。MCP 不会自动发送消息。没有名额或执行人忙时留待下轮，缺少会话时按 `sessions` 处理。
3. 原执行人重新 `startPack`，修正后在同一个任务上 `submitPack`。验收人逐项复验新版，只有通过才算 `done` 和 100%。反复返工仍无进展时，汇总分歧交给上级决策。

## 分级汇报

`report({actorId, fromId, level, text})` 中，`fromId` 和 `actorId` 都填自己的成员编号。系统自动选择直属上级。只有项目负责人的报告直接送达用户。

- `normal` 用于阶段摘要。日常步骤留在进度记录里。
- `important` 用于影响交付的问题或需要上级决定的事项。
- `urgent` 仅用于必须立即处理的风险。优先展示不保证对方会话自动启动。

**像当面汇报一样写 `text`。** 合并重复事项，用 1–2 句自然的话，建议 60 字以内。第一句说结果，有问题先说影响。需要跟进时再说下一步，或请谁决定什么。只保留影响判断的数字，省略人员名单、会话绑定、内部字段（如 `staffed`）、命令和日志。检查证据放在任务的 `output` 或 `feedback` 里。

- 进展示例「质量组和架构组已就位，原有三个组继续开发。」
- 风险示例「旧存档仍无法恢复，今天的版本暂不能发布。工程师正在修复，之后由质量组复验。」

登记整理汇报时，`reportHint` 会提示写法。提交 `report` 后如收到 `reportHint`，说明本次已保存，下次调整即可，不要重发。处理完收件箱内容后，用 `readReports({projectId, actorId, ids})` 批量标记对应报告 ID。不要提前清空未处理事项。

## 托管交付

桌面端已停止提供托管执行入口。此章节保留供旧版客户端查询。现有工作由原 Codex 会话继续，先核对执行人、任务状态和已有成果，避免重复启动。按[一线成员](#一线成员)的流程通过 MCP 提交结果。
