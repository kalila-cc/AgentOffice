// 演示区独立于本地项目和 MCP 服务，永不启动执行器。
module.exports = function populate(db) {
  const doOp = (op, a) => db.call(op, a);
  const project = doOp('createProject', {
    name: '浮岛物语',
    description: '完成浮岛探索游戏的首个可玩章节，交付角色动作、互动场景和可运行的试玩版本。',
    leadName: '青禾',
    hasArt: true,
    sessionId: '示例会话 A',
    maxActive: 6,
  });
  const projectId = project.id,
    root = project.leadId;
  const team = [],
    workers = [];
  const meta = [
    [
      '美术部',
      '知夏',
      '统一美术风格，验收角色与环境素材。',
      ['阿澈', '角色设计师', '负责剑士的造型、整套动作和导出规范。'],
      ['桃子', '角色设计师', '负责法师的造型、整套动作和导出规范。'],
      ['松果', '场景设计师', '构建浮岛与港口的场景资源。'],
    ],
    [
      '研发部',
      '云舟',
      '规划技术实现，协调客户端与玩法系统的联调。',
      ['北辰', '客户端工程师', '实现角色控制与场景切换。'],
      ['小满', '玩法工程师', '实现任务、收集和交互系统。'],
      ['谷雨', '工具工程师', '维护素材导入及资源验证工具。'],
    ],
    [
      '测试部',
      '星野',
      '设计验收方案，复核缺陷与回归测试。',
      ['橙子', '测试工程师', '验证角色动作与碰撞范围。'],
      ['小白', '测试工程师', '验证任务流程及存档恢复。'],
    ],
  ];
  let seq = 1;
  const session = () => '示例会话 ' + String.fromCharCode(65 + seq++);
  function edit(memberId, description) {
    doOp('updateMember', { memberId, description });
  }
  edit(root, '统筹首章制作，协调跨部门依赖，负责版本验收与交付。');
  for (const [name, leadName, description, ...members] of meta) {
    const d = doOp('createDepartment', { projectId, name, leadName, description, sessionId: session(),
      ...(name === '美术部' && { discipline: 'art' }) });
    team.push(d.leadId);
    edit(d.leadId, description);
    for (const [name, role, description] of members)
      workers.push(
        doOp('createMember', {
          departmentId: d.id,
          name,
          role,
          description,
          sessionId: session(),
          ...(name === '小白' && { effort: 'medium' }),
        }).id,
      );
  }
  const [art, dev] = team;
  function pack(assigneeId, title, description, criteria, progress, update, dependsOn = []) {
    const id = doOp('createPack', { projectId, title, assigneeId, description, criteria, dependsOn }).id;
    if (progress) {
      doOp('startPack', { packId: id });
      if (progress < 99) doOp('progressPack', { packId: id, progress, ...update });
      else {
        doOp('submitPack', { packId: id, output: update });
        if (progress === 100)
          doOp('reviewPack', { packId: id, accept: true, feedback: '已核对交付清单，通过验收。' });
      }
    }
    return id;
  }
  const guide = pack(
    workers[0],
    '角色与场景风格规范',
    '统一首章的配色、视角和像素比例。',
    '提供色板、标准角色与场景样张。',
    100,
    '已交付风格指南与标准色板。',
  );
  pack(
    workers[3],
    '首章交互技术方案',
    '明确场景切换、角色控制、任务状态的接口。',
    '接口定义完整，客户端可以按说明接入并测试。',
    100,
    '提交首章技术方案与事件清单。',
  );
  pack(
    workers[6],
    '首章验收测试清单',
    '覆盖移动、战斗、存档和场景切换。',
    '各关键流程都有正常与异常测试用例。',
    100,
    '已覆盖 26 个核心用例。',
  );
  pack(
    workers[5],
    '资源导入与校验工具',
    '统一角色与场景的导入检查。',
    '导入时报告尺寸、目录、文件名问题。',
    100,
    '提交校验工具及使用说明。',
  );
  pack(
    workers[0],
    '剑士 · 整套动作素材',
    '完成剑士的待机、奔跑、攻击与受击动作，整理导出文件。',
    '四组动作起止帧衔接，透明背景，锚点一致。',
    76,
    { note: '待机、奔跑和攻击动作已完成。', nextAction: '补齐受击动作并检查衔接' },
    [guide],
  );
  pack(
    workers[1],
    '法师 · 整套动作素材',
    '完成法师的角色设定与四组动作。',
    '符合统一比例，帧序与命名通过校验。',
    54,
    { note: '法师的四组动作已有初稿。', nextAction: '统一各帧的披风配色' },
    [guide],
  );
  const scene = pack(
    workers[2],
    '浮岛港口 · 场景资源',
    '交付港口前、中、远景分层。',
    '三层素材分别导出，无破边与接缝。',
    99,
    '港口三层场景图和导入清单已提交。',
  );
  const player = pack(
    workers[3],
    '角色移动与场景切换',
    '接入骨骼动画、碰撞检测和场景传送。',
    '移动无穿模，场景间能往返。',
    68,
    { note: '角色移动和碰撞检测已接入。', nextAction: '测试往返港口时的落点' },
  );
  pack(
    workers[4],
    '首章任务与背包系统',
    '让玩家能采集物品、完成对话并将奖励放入背包。',
    '重新读档后任务状态及道具数量正确。',
    99,
    '首章任务流程已完成，背包读写测试通过。',
  );
  pack(workers[6], '角色动作回归测试', '核对碰撞范围与动作切换。', '提交复测记录与缺陷清单。', 0, '', [player]);
  pack(workers[7], '港口可探索区域测试', '检查港口边界和物体遮挡是否正常。', '提交区域边界测试记录。', 0, '', [
    scene,
  ]);
  pack(
    workers[5],
    '首章试玩版集成与交付',
    '整合美术、玩法和测试成果，生成试玩版交给主管验收。',
    '关键流程通过，影响试玩的问题已修复，版本说明已整理。',
    0,
    '',
    [player, scene],
  );
  function report(fromId, text, level = 'normal') {
    doOp('report', { fromId, text, level });
  }
  report(workers[0], '剑士的待机、奔跑与攻击动作已经完成。');
  report(workers[1], '法师动作进入细化阶段，正在统一披风配色。');
  report(art, '美术规范已定稿。两个角色的整套动作正在并行制作，港口场景已提交验收。');
  report(dev, '背包读写自测通过，首章任务与背包系统已提交验收。', 'important');
  report(root, '首章方案已通过。接下来验收港口场景和任务系统。');
  return project;
};
