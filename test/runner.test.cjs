'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createRunner } = require('../runner/index.cjs');
const { executeCodex, buildArgs } = require('../runner/codex.cjs');

function tmp(t, onClose) {
  const root = path.resolve(__dirname, '../runner');
  const dir = fs.mkdtempSync(path.join(root, '.test-'));
  t.after(async () => {
    await onClose?.();
    assert.equal(path.dirname(dir), root);
    assert.match(path.basename(dir), /^\.test-\w+$/);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return dir;
}

const completed = { status: 'submitted', summary: '已完成', files: [], verification: '核对通过' };
function fakeCli(script) {
  return (job) =>
    executeCodex(job, {
      binary: process.execPath,
      prefix: [
        '-e',
        'const send=e=>console.log(JSON.stringify(e));' +
          'const args=process.argv.slice(1);let prompt="";' +
          'process.stdin.setEncoding("utf8").on("data",s=>prompt+=s).on("end",()=>{' +
          script +
          '});',
        '--',
      ],
    });
}

test('CLI uses scoped write sandbox, exact resume UUID and stdin without shell interpolation', async (t) => {
  const cwd = tmp(t);
  const threadId = randomUUID();
  const opts = { threadId, cwd, effort: 'medium' };
  const args = buildArgs(opts);
  assert.ok(args.includes('workspace-write'));
  assert.ok(args.includes('model_reasoning_effort="medium"'));
  assert.deepEqual(args.slice(-3), ['resume', threadId, '-']);
  assert.ok(!args.some((a) => /bypass|danger-full-access|--last|--trust/.test(a)));
  assert.throws(() => buildArgs({ ...opts, threadId: '--last' }), /无效/);
  assert.throws(() => buildArgs({ ...opts, effort: 'unknown' }), /不支持/);
  const prompt = '只读资料 & "-<tag>" 你好';
  let observed;
  const result = await fakeCli(`
    if (args.at(-2) !== "${threadId}" || args.at(-1) !== "-" || prompt!==${JSON.stringify(prompt)}) process.exit(2);
    send({type:"thread.started", thread_id:"${threadId}"});
    send({type:"turn.started"});
    send({type:"item.completed",item:{type:"agent_message",text:"中间说明"}});
    send({type:"item.completed",item:{type:"agent_message",text:JSON.stringify(${JSON.stringify(completed)})}});
    send({type:"turn.completed"});
  `)({
    ...opts,
    prompt,
    signal: new AbortController().signal,
    onThread: (id) => {
      observed = id;
    },
  });
  assert.equal(observed, threadId);
  assert.deepEqual(result, completed);
});

test('CLI rejects foreign threads, incomplete runs and malformed handoffs, redacts errors', async (t) => {
  const cwd = tmp(t);
  const threadId = randomUUID();
  const job = { cwd, threadId, prompt: 'p', effort: 'xhigh', signal: new AbortController().signal, onThread() {} };
  const start = 'send({type:"thread.started",thread_id:"' + threadId + '"});';
  await assert.rejects(fakeCli('send({type:"thread.started",thread_id:"' + randomUUID() + '"});')(job), /会话身份/);
  await assert.rejects(fakeCli(start + 'send({type:"turn.completed"});')(job), /结构化/);
  await assert.rejects(fakeCli(start)(job), /未正常完成/);
  await assert.rejects(
    fakeCli('console.error("401 secret_action_data");process.exitCode=1;')(job),
    (err) => /登录/.test(err.message) && !/secret_action/.test(err.message),
  );
});

test('CLI abort stops a real subprocess without another inference turn', async (t) => {
  const controller = new AbortController();
  const threadId = randomUUID();
  await assert.rejects(
    fakeCli('send({type:"thread.started", thread_id:"' + threadId + '"});setInterval(()=>{},500);')({
      cwd: tmp(t),
      prompt: 'p',
      effort: 'high',
      signal: controller.signal,
      onThread: () => controller.abort(),
    }),
    /停止/,
  );
});

test('heavy task limits are set in child CLI env only and preserve stricter defaults', async (t) => {
  const cwd = tmp(t);
  const initial = process.env.CMAKE_BUILD_PARALLEL_LEVEL;
  const normal = process.env.CARGO_BUILD_JOBS;
  const threadId = randomUUID();
  const execute = fakeCli(`
    send({type:"thread.started",thread_id:"${threadId}"});
    send({type:"item.completed",item:{type:"agent_message",text:JSON.stringify({
      cmake:process.env.CMAKE_BUILD_PARALLEL_LEVEL,cargo:process.env.CARGO_BUILD_JOBS
    })}});
    send({type:"turn.completed"});
  `);
  try {
    process.env.CMAKE_BUILD_PARALLEL_LEVEL = '1';
    process.env.CARGO_BUILD_JOBS = '12';
    const job = { cwd, effort: 'high', prompt: 'p', signal: new AbortController().signal, onThread() {} };
    assert.deepEqual(await execute({ ...job, workload: 'heavy' }), { cmake: '1', cargo: '2' });
    assert.deepEqual(await execute({ ...job, workload: 'normal' }), { cmake: '1', cargo: '12' });
    assert.equal(process.env.CARGO_BUILD_JOBS, '12');
  } finally {
    if (initial === undefined) delete process.env.CMAKE_BUILD_PARALLEL_LEVEL;
    else process.env.CMAKE_BUILD_PARALLEL_LEVEL = initial;
    if (normal === undefined) delete process.env.CARGO_BUILD_JOBS;
    else process.env.CARGO_BUILD_JOBS = normal;
  }
});

function fixture(t, execute, sessionId) {
  const { Store } = require('../core/store.cjs');
  const dir = tmp(t, async () => {
    await runner.close();
    store.close();
  });
  const dataDir = path.join(dir, 'db');
  const cwd = path.join(dir, '美术 资料');
  fs.mkdirSync(cwd);
  const store = new Store(path.join(dataDir, 'office.sqlite'));
  const project = store.call('createProject', { name: '素材项目' });
  const department = store.call('createDepartment', { projectId: project.id, name: '美术部' });
  const member = store.call('createMember', {
    departmentId: department.id,
    name: '员工一',
    role: '原画师',
    effort: 'xhigh',
    sessionId: sessionId || '',
  });
  const pack = store.call('createPack', {
    projectId: project.id,
    title: '完整美术任务',
    criteria: '一致性校验',
    assigneeId: member.id,
  });
  let changes = 0;
  const runner = createRunner({ store, dataDir, execute, onChange: () => ++changes });
  const get = () => store.call('getPack', { packId: pack.id });
  return { cwd, dataDir, store, runner, member, packId: pack.id, changes: () => changes, get };
}

test('托管任务仅附带适用的现行规范，相关规则改动后旧排队授权失效', async (t) => {
  const { authorizationStamp } = require('../runner/queue.cjs');
  let text;
  const f = fixture(t, (job) => {
    text = job.prompt;
    job.onThread(randomUUID());
    return completed;
  });
  const projectId = f.get().projectId;
  const stamp = () =>
    authorizationStamp(f.store.call('snapshot', { projectId, executionOnly: true }), f.packId, f.cwd);
  const publish = (args) => f.store.call('saveContext', { projectId, ...args });
  const before = stamp();
  const other = f.store.call('createDepartment', { projectId, name: '校对' });
  publish({ departmentId: other.id, title: '校对专用', content: '无关信息' });
  assert.equal(stamp(), before);
  const shared = publish({ title: '约定', content: '旧版内容' });
  assert.notEqual(stamp(), before);
  publish({ contextId: shared.id, content: '新版内容', expectedVersion: 1 });
  publish({ departmentId: f.member.departmentId, title: '部门细则', content: '只给本组' });
  const stale = publish({ title: '过期指导', content: '已停用' });
  publish({ contextId: stale.id, expectedVersion: 1, archived: true });
  await f.runner.run(f.packId, f.cwd);
  assert.match(text, /新版内容/);
  assert.match(text, /只给本组/);
  assert.doesNotMatch(text, /无关信息|旧版内容|已停用/);
});

test('托管任务准备指令后规范变化，不按旧版启动或占用名额', async (t) => {
  let starts = 0;
  const f = fixture(t, () => starts++);
  const projectId = f.get().projectId;
  const original = f.store.call.bind(f.store);
  f.store.call = (op, args) => {
    if (op === 'startPack') original('saveContext', { projectId, title: '新约定', content: '等待确认' });
    return original(op, args);
  };
  await assert.rejects(f.runner.run(f.packId, f.cwd), /共享上下文已变更/);
  assert.equal(starts, 0);
  assert.equal(f.get().status, 'todo');
  assert.equal(original('snapshot', { projectId }).members.find((m) => m.id === f.member.id).status, 'waiting');
  assert.equal(original('getLimits', { projectId }).project.active, 0);
});

test('single authorized work package reaches review, resumes its worker after rework, enforces folder identity', async (t) => {
  const id = randomUUID();
  const jobs = [];
  const f = fixture(t, (job) => {
    jobs.push(job);
    job.onThread(id);
    fs.writeFileSync(path.join(job.cwd, '方案.txt'), 'ok');
    return { ...completed, files: ['方案.txt'] };
  });
  const { runner, packId, store, cwd } = f;
  assert.equal(jobs.length, 0);
  assert.equal((await runner.run(packId, cwd)).status, 'review');
  assert.equal(jobs[0].effort, 'xhigh');
  assert.equal(jobs[0].threadId, '');
  assert.match(jobs[0].prompt, /一致性校验/);
  assert.match(f.get().output, /方案\.txt/);
  assert.deepEqual(runner.list(), []);
  assert.ok(f.changes() >= 2);
  await assert.rejects(runner.run(packId, cwd), /不能启动/);
  store.call('reviewPack', { packId, accept: false, feedback: '调整颜色' });
  assert.equal(jobs.length, 1);
  const another = path.join(cwd, 'elsewhere');
  fs.mkdirSync(another);
  await assert.rejects(runner.run(packId, another), /选回原文件夹/);
  assert.equal(f.get().status, 'rework');
  assert.equal((await runner.run(packId, cwd)).status, 'review');
  assert.equal(jobs[1].threadId, id);
  assert.match(jobs[1].prompt, /调整颜色/);
  assert.equal(f.get().revision, 2);
});

test('never takes over an external session or launches against application data', async (t) => {
  let launches = 0;
  const { runner, cwd, dataDir, packId, get } = fixture(t, () => launches++, randomUUID());
  await assert.rejects(runner.run(packId, cwd), /外部会话/);
  await assert.rejects(runner.run(packId, dataDir), /重叠/);
  await assert.rejects(runner.run(packId, path.dirname(cwd)), /重叠/);
  await assert.rejects(runner.run(packId, '.'), /子目录/);
  assert.equal(launches, 0);
  assert.equal(get().status, 'todo');
});

test('repeat starts are locked; shutdown and cancellation persist blocking without retry', async (t) => {
  let starts = 0;
  const { runner, packId, cwd, get } = fixture(t, (job) => {
    starts++;
    job.onThread(job.threadId || randomUUID());
    return new Promise((resolve, reject) =>
      job.signal.addEventListener('abort', () => reject(new Error('已停止执行'))),
    );
  });
  const pending = runner.run(packId, cwd);
  assert.equal(runner.list().length, 1);
  await assert.rejects(runner.run(packId, cwd), /已在执行/);
  assert.ok(runner.stop(packId));
  await assert.rejects(pending, /已停止/);
  assert.equal(get().status, 'blocked');
  assert.equal(runner.stop(packId), false);
  const second = assert.rejects(runner.run(packId, cwd), /已停止/);
  await new Promise((resolve) => setImmediate(resolve));
  await runner.close();
  await second;
  assert.equal(starts, 2);
  assert.equal(get().status, 'blocked');
  await assert.rejects(runner.run(packId, cwd), /关闭/);
});

test('托管任务说明分列可修改和只读范围，范围冲突只交直属主管', async (t) => {
  const { store, runner, cwd, packId, get } = fixture(t, (job) => {
    assert.match(job.prompt, /"可修改范围":"动作图","只读范围":"原画"/);
    assert.match(job.prompt, /不直接询问用户/);
    job.onThread(randomUUID());
    return { ...completed, status: 'blocked', summary: '范围待确认 · 是否包含分层文件？' };
  });
  const actorId = get().reviewerId;
  store.call('updatePack', { packId, actorId, writeScope: '动作图', readOnlyScope: '原画' });
  const paused = await runner.run(packId, cwd);
  assert.equal(paused.toId, actorId);
  assert.equal(paused.scopeRequestId, get().scopeRequestId);
  assert.equal(store.call('inbox', { memberId: actorId }).length, 1);
});

test('missing artifacts and structured blockers never auto-submit', async (t) => {
  let launches = 0;
  const { runner, cwd, packId, get } = fixture(t, (job) => {
    job.onThread(job.threadId || randomUUID());
    return ++launches === 1
      ? { ...completed, files: ['../db/office.sqlite'] }
      : { ...completed, status: 'blocked', summary: '需要设计规范' };
  });
  await assert.rejects(runner.run(packId, cwd), /授权目录/);
  assert.equal(get().status, 'blocked');
  assert.equal((await runner.run(packId, cwd)).status, 'blocked');
  assert.equal(get().revision, 0);
});

test('end-to-end fake executable creates a file and hands the real Store a reviewed artifact list', async (t) => {
  const id = randomUUID();
  const { runner, cwd, packId, store, member } = fixture(
    t,
    fakeCli(`
    const fs = require("node:fs");
    if (!prompt.includes("完整美术任务") || args.at(-1) !== "-") process.exit(2);
    if (!JSON.parse(fs.readFileSync(args[args.indexOf("--output-schema")+1])).required.includes("files"))
      process.exit(3);
    send({type:"thread.started", thread_id:"${id}"});
    fs.writeFileSync("artifact.txt", "delivered");
    send({type:"item.completed",item:{type:"agent_message",text:JSON.stringify({
      status:"submitted", summary:"提交", files:["artifact.txt"], verification:"已读取"
    })}});
    send({type:"turn.completed"});
  `),
  );
  const pack = await runner.run(packId, cwd);
  assert.equal(pack.status, 'review');
  assert.match(pack.output, /artifact\.txt/);
  assert.equal(fs.readFileSync(path.join(cwd, 'artifact.txt'), 'utf8'), 'delivered');
  const snapshot = store.call('snapshot', { projectId: member.projectId });
  assert.equal(snapshot.members.find((m) => m.id === member.id).sessionId, id);
  assert.equal(snapshot.members.find((m) => m.id === member.id).status, 'waiting');
});
