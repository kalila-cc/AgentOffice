const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const { _electron: electron } = require('playwright-core');
const { values: { only }, positionals } = require('node:util').parseArgs({
  options: { only: { type: 'string' } },
  allowPositionals: true,
});
const scopes = ['notifications', 'waits', 'scope', 'cover', 'tabs', 'activity', 'sync', 'sessions', 'zoom', 'org', 'theme', 'controls', 'boundary', 'resources', 'phases'];
if (positionals.length > 1 || (only !== undefined && !scopes.includes(only))) {
  console.error('Usage: desktop-check.cjs [exe] [--only=' + scopes.join('|') + ']');
  process.exit(1);
}
const [executable] = positionals;
const root = path.resolve(__dirname, '..');
const db = path.join(root, 'work', 'ui-e2e-' + Date.now(), 'office.sqlite');
// A desktop test must never read or change the developer's own servers.
const codexHome = path.join(path.dirname(db), 'codex');
fs.mkdirSync(codexHome, { recursive: true });
const { Store } = require('../core/store.cjs');

function mockSession(initial, effort, paddingMiB = 0) {
  const { randomUUID } = require('node:crypto');
  const { DatabaseSync } = require('node:sqlite');
  const home = path.join(codexHome, 'sessions', '2026', '01', '01');
  fs.mkdirSync(home, { recursive: true });
  const id = randomUUID();
  const filename = path.join(home, 'rollout-2026-01-01T12-00-00-' + id + '.jsonl');
  const index = new DatabaseSync(path.join(codexHome, 'state_5.sqlite'));
  try {
    index.exec('CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, rollout_path TEXT, archived INTEGER DEFAULT 0, reasoning_effort TEXT)');
    index.prepare('INSERT INTO threads(id,rollout_path,reasoning_effort) VALUES (?,?,?)').run(id, filename, effort);
  } finally { index.close(); }
  function setEffort(value) {
    const db = new DatabaseSync(path.join(codexHome, 'state_5.sqlite'));
    try { db.prepare('UPDATE threads SET reasoning_effort=? WHERE id=?').run(value, id); }
    finally { db.close(); }
  }
  const append = (type, at = Date.now()) => fs.appendFileSync(filename,
    JSON.stringify({ timestamp: new Date(at).toISOString(), type: 'event_msg', payload: { type, turn_id: 't' } }) + '\n',
  );
  append(initial);
  if (paddingMiB) {
    const line = JSON.stringify({ timestamp: new Date().toISOString(), type: 'compacted',
      payload: { message: 'x'.repeat(1024 * 1024) } }) + '\n';
    for (let i = 0; i < paddingMiB; i++) fs.appendFileSync(filename, line);
    append('item_completed');
  }
  return { id, append, setEffort };
}

function sessionFixture() {
  const { randomUUID } = require('node:crypto');
  const s = new Store(db, { capacity: () => ({ maxHeavy: 2 }) });
  try {
    // The original two-second polling loop would take over 30 seconds to resolve this turn.
    const running = mockSession('task_started', 'persistent', 66), ended = mockSession('task_complete', 'medium');
    const replacement = mockSession('task_complete', 'low').id;
    const { id: projectId, leadId } = s.call('createProject', { name: '观察会话', sessionId: randomUUID() });
    const { id: departmentId, leadId: manager } = s.call('createDepartment', { projectId, name: '研发组' });
    // Neither an unknown session nor an unbound member has a confirmed turn.
    for (const memberId of [leadId, manager]) {
      s.call('updateMember', { actorId: memberId, memberId, activity: 'coordinate' });
    }
    const worker = (name, sessionId) => s.call('createMember', { departmentId, name, role: '工程师', sessionId });
    const idle = worker('小雨', running.id);
    s.call('report', { fromId: idle.id, text: '上轮交付已确认。' });
    const active = worker('小雪', ended.id);
    const job = s.call('createPack', { projectId, assigneeId: active.id, title: '恢复旧存档' });
    s.call('startPack', { packId: job.id });
    s.call('progressPack', { packId: job.id, actorId: active.id, progress: 42, note: '已恢复历史存档。' });
    return { projectId, idle, running, ended, replacement };
  } finally {
    s.close();
  }
}

async function verifySessions(p, { projectId, idle, running, ended, replacement }) {
  const wait = { timeout: 7500 };
  const card = (name) => p.locator('.tree .member').filter({ hasText: name });
  const rain = card('小雨'), snow = card('小雪');
  const s = new Store(db, { capacity: () => ({ maxHeavy: 2 }) });
  try {
    const before = s.call('snapshot', { projectId });
    await rain.locator('[data-session=running]').waitFor(wait);
    await rain.locator('.status.s-working .work-bars').waitFor();
    await snow.locator('[data-session=ended]').waitFor();
    await snow.locator('.status.s-waiting').waitFor();
    assert.equal(await snow.locator('.current-work b').innerText(), '42%');
    assert.equal(await rain.locator('.work-sheen').count(), 1);
    assert.equal(await snow.locator('.work-sheen, .work-bars, .dot.working').count(), 0);
    await p.locator('.root-employee [data-session=unknown]').waitFor();
    await p.locator('.root-employee .status.s-waiting').waitFor();
    await p.locator('.boss .member:has([data-session=unbound]) .status.s-waiting').waitFor();
    await p.locator('.session-summary').getByText('已绑定 3 / 4').waitFor();
    const read = (projectId) => p.evaluate((projectId) => window.office.call('sessionStates', { projectId }), projectId);
    assert.deepEqual(await read('example'), {});
    assert.deepEqual(Object.keys(await read(projectId)).sort(), [running.id, ended.id].sort());
    const workCount = p.locator('.inspector .dot.working + span + b');
    assert.equal(await workCount.innerText(), '1');
    running.append('turn_aborted');
    await rain.locator('[data-session=interrupted]').waitFor(wait);
    assert.equal(await workCount.innerText(), '0');
    await rain.locator('.s-sleeping').waitFor();
    await snow.click();
    const detail = p.locator('.session-detail');
    const effort = p.locator('.inspector dt').filter({ hasText: /^推理强度$/ }).locator('+ dd');
    await effort.getByText('medium', { exact: true }).waitFor();
    assert.doesNotMatch(await p.locator('.inspector').innerText(), /建议推理强度|xhigh/);
    ended.setEffort('high');
    await effort.getByText('high', { exact: true }).waitFor(wait);
    await detail.locator('[data-session=ended]').waitFor();
    await p.locator('.inspector .status.s-waiting').waitFor();
    ended.append('turn_started');
    await detail.locator('[data-session=running]').waitFor(wait);
    await snow.locator('.status.s-working').waitFor();
    assert.equal(await snow.locator('.work-sheen, .work-bars, .dot.working').count(), 3);
    ended.append('task_complete');
    await detail.locator('[data-session=ended]').waitFor(wait);
    await snow.locator('.status.s-waiting').waitFor();
    assert.equal(await snow.locator('.current-work b').innerText(), '42%');
    assert.equal(await snow.locator('.work-sheen, .work-bars, .dot.working').count(), 0);
    await p.locator('.inspector .status.s-waiting').waitFor();
    await rain.click();
    await detail.locator('[data-session=interrupted]').waitFor(wait);
    await effort.getByText('persistent', { exact: true }).waitFor();
    await rain.locator('.s-sleeping').waitFor();
    await p.getByRole('button', { name: '成员列表', exact: true }).click();
    const row = p.locator('button.listrow').filter({ hasText: '小雨' });
    await p.locator('.listrow.hd').getByText('推理强度', { exact: true }).waitFor();
    const persistent = row.getByText('persistent', { exact: true });
    await persistent.waitFor();
    assert.ok(await persistent.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await p.locator('button.listrow:has([data-session=unknown])').getByText('未知', { exact: true }).waitFor();
    await p.locator('button.listrow:has([data-session=unbound])').getByText('—', { exact: true }).waitFor();
    assert.doesNotMatch(await p.locator('.row-table').innerText(), /建议强度|xhigh/);
    await row.locator('[data-session=interrupted]').waitFor();
    await p.locator('button.listrow [data-session=unbound]').waitFor();
    const jobRow = p.locator('button.listrow').filter({ hasText: '小雪' });
    await jobRow.getByText('high', { exact: true }).waitFor();
    await jobRow.locator('.status.s-waiting').waitFor();
    ended.append('turn_started');
    await jobRow.locator('[data-session=running]').waitFor(wait);
    await jobRow.locator('.status.s-working .work-bars').waitFor();
    ended.append('turn_aborted');
    await jobRow.locator('[data-session=interrupted]').waitFor(wait);
    await jobRow.locator('.status.s-waiting').waitFor();
    assert.equal(await jobRow.locator('.work-sheen').count(), 0);
    ended.append('turn_started', Date.now() - 310_000);
    await jobRow.locator('[data-session=stale]').waitFor(wait);
    await jobRow.locator('.status.s-waiting').waitFor();
    assert.equal(await jobRow.locator('.work-sheen').count(), 0);
    assert.deepEqual(s.call('snapshot', { projectId }), before);
    assert.equal(s.call('getLimits', { projectId }).project.active, 1);
    s.call('updateMember', { memberId: idle.id, sessionId: replacement, expectedSessionId: running.id });
    await row.locator('[data-session=ended]').waitFor(wait);
    await row.getByText('low', { exact: true }).waitFor();
    await effort.getByText('low', { exact: true }).waitFor();
    assert.deepEqual(Object.keys(await read(projectId)).sort(), [replacement, ended.id].sort());
    await row.locator('.s-sleeping').waitFor();
    await verifyViewer(p);
    await p.locator('.sidebar').getByTitle('活动记录', { exact: true }).click();
    await p.locator('.activity').getByText(/新增成员「小雨」/).waitFor();
    assert.doesNotMatch(await p.locator('.activity').innerText(), /建议推理强度/);
  } finally {
    s.close();
  }
}

function waitFixture() {
  const s = new Store(db, { capacity: () => ({ maxHeavy: 3 }) });
  try {
    const projectId = s.call('createProject', { name: '海岸协作演示', leadName: '青禾' }).id;
    const dept = (name, leadName) => s.call('createDepartment', { projectId, name, leadName }).id;
    const art = dept('场景设计', '小秋'), dev = dept('交互与导览', '小陆'), qa = dept('质量组', '小安');
    const worker = (departmentId, name, role) => s.call('createMember', { departmentId, name, role }).id;
    const reviewerId = worker(qa, '小冬', '功能验收与回归审查');
    const make = (assigneeId, title, dependsOn = []) => ({
      actorId: assigneeId, packId: s.call('createPack', { projectId, title, assigneeId, reviewerId, dependsOn }).id,
    });
    const film = make(worker(dev, '小夏', '桌面与发布'), '录制同版的灯塔与海鸥实景');
    s.call('startPack', film);
    s.call('progressPack', { ...film, progress: 71, note: '三处取景已完成。' });
    const bridge = make(worker(dev, '小林', '航路与寻路验证'), '检查沿海步道的转弯与通行情况');
    const bird = make(worker(art, '小雨', '居民与动物动画'), '小海鸥起飞和落地动作');
    const scene = make(worker(art, '小周', '渲染与内存优化'), '海边广场的旗帜与风动效果');
    for (const task of [bridge, bird]) {
      s.call('startPack', task);
      s.call('submitPack', { ...task, output: '自检通过', ...(task === bridge && { evidencePackId: film.packId }) });
    }
    s.call('blockPack', { ...scene, needsClarification: true, reason: '取景时是否允许更新现有对照图？' });
    const integrator = worker(dev, '小陈', '界面与输入');
    const final = make(integrator, '全项目总验收', [scene.packId]);
    const handover = make(integrator, '整合海岸场景并交接正式版',
      [bridge.packId, film.packId, bird.packId, scene.packId]);
    const age = s.db.prepare('UPDATE events SET createdAt=? WHERE packId=?');
    for (const [task, seconds] of [[film, 1350], [bridge, 963], [bird, 725], [scene, 484], [final, 4500], [handover, 184]])
      age.run(new Date(Date.now() - seconds * 1000).toISOString(), task.packId);
    return { film, bird, bridge, scene, handover, final, reviewerId, qa };
  } finally { s.close(); }
}

// A shared card is valid, but every waiting member must have their own
// selectable origin and path. A count alone would miss duplicate origins.
async function verifyWaitCoverage(p) {
  const inspect = (selector, key) => p.locator(selector).evaluateAll((els, attr) =>
    els.map((el) => el.dataset[attr]).sort(), key);
  const ids = await inspect('.waiting-members button', 'member');
  assert.ok(ids.length > 0);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(await inspect('.wait-graph [data-waiter]', 'waiter'), ids);
  assert.deepEqual(await inspect('.wait-path', 'from'), ids);
}

async function verifyWaits(app, p, visit, { film, bird, bridge, scene, handover, final, reviewerId, qa }) {
  const shot = async (name) => {
    if (process.env.AGENTOFFICE_SCREENSHOTS)
      await p.screenshot({ path: path.join(root, 'work', 'waits-' + name + '.png') });
  };
  const resize = async (size) => {
    await app.evaluate(({ BrowserWindow }, dims) => BrowserWindow.getAllWindows()[0].setSize(...dims), size);
    await p.waitForTimeout(290);
  };
  await resize([1510, 948]);
  await p.locator('.twig .member .wait-line').first().waitFor();
  assert.equal(await p.locator('.twig .member .wait-line').count(), 4);
  assert.match(await p.locator('.twig .member').filter({ hasText: '小陈' }).innerText(), /整合海岸场景.*交接正式版/s);
  const waiting = await p.locator('.tree .member:has(.status.s-waiting) strong').allTextContents();
  await shot('tree');
  await p.locator('.wait-shortcut').first().click();
  const detail = p.locator('.wait-inspector');
  await detail.waitFor();
  assert.equal(await p.locator('.wait-head span').first().innerText(), '等待关系（9） · 每人一项');
  assert.deepEqual((await p.locator('.waiting-members b').allTextContents()).sort(), waiting.sort());
  await verifyWaitCoverage(p);
  assert.equal(await p.locator('.wait-tabs').count(), 0);
  const box = (t) => p.locator('.wait-graph [data-task="' + t.packId + '"]');
  assert.equal(await p.locator('.k-confirm').count(), 1);
  assert.equal(await p.locator('.k-reviewer').count(), 1);
  assert.equal(await p.locator('.k-dependency').count(), 1);
  assert.equal(await p.locator('.wait-path').count(), 9);
  assert.equal(await box(final).count(), 0);
  for (const t of [handover, bridge, bird, scene, film]) assert.equal(await box(t).count(), 1);
  assert.match(await p.locator('.wait-big').innerText(), /3分/);
  const [a, b, c] = await Promise.all([handover, bridge, film].map((t) => box(t).boundingBox()));
  assert.ok(a.x + a.width < b.x && b.x + b.width < c.x);
  assert.equal(await p.locator('.wait-path[data-traced]').count(), 4);
  await p.locator('.waiting-members button').filter({ hasText: '小陆' }).click();
  await detail.getByText('前置阻塞', { exact: true }).waitFor();
  assert.equal(await detail.locator('.wait-follow').count(), 2);
  assert.match(await detail.innerText(), /小陆.*小陈.*小林.*小夏/s);
  assert.equal(await p.locator('.k-department[aria-pressed=true]').count(), 1);
  assert.equal(await p.locator('.wait-path[data-traced]').count(), 3);
  await box(bridge).getByText('等验收材料').waitFor();
  await p.locator('.k-evidence').click();
  assert.match(await detail.innerText(), /小夏/);
  const before = await p.locator('.wait-big').innerText();
  assert.match(before, /16分/);
  await p.waitForFunction((old) => document.querySelector('.wait-big').innerText !== old, before);
  await shot('dark');
  await detail.locator('.wait-follow').first().click();
  await detail.getByText('前置任务', { exact: true }).waitFor();
  await p.locator('.k-scope').click();
  await detail.getByText('取景时是否允许更新现有对照图？').waitFor();
  await box(handover).click();
  await detail.getByText('查看任务', { exact: true }).click();
  await p.locator('dialog[open] .task-waits').waitFor();
  assert.equal(await p.locator('.task-waits .wait-duration').count(), 4);
  await p.keyboard.press('Escape');
  await p.locator('.dept-choice').selectOption(qa);
  await p.locator('.k-scope').waitFor({ state: 'hidden' });
  await p.locator('.k-review').waitFor();
  assert.deepEqual(await p.locator('.waiting-members b').allTextContents(), ['小冬']);
  await p.locator('.dept-choice').selectOption('');
  await p.getByRole('switch', { name: '深色模式' }).click();
  await resize([1024, 720]);
  await p.locator('.k-evidence').click();
  await shot('light');
  assert.ok(await p.locator('.wait-viewport').evaluate((el) => el.scrollWidth <= el.clientWidth));
  assert.ok(await p.locator('.wait-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth));
  const s = new Store(db);
  try {
    s.call('submitPack', { ...film, output: '交付实景录屏' });
    await p.locator('.k-evidence').waitFor({ state: 'hidden', timeout: 7500 });
    assert.equal(await p.locator('.k-review').count(), 3);
    const reviewer = p.locator('.wait-dest').filter({ hasText: '小冬' });
    assert.equal(await reviewer.count(), 1);
    await reviewer.getByText('待验收 3 项').waitFor();
    const birdReview = p.locator('.k-review[data-wait^="' + bird.packId + '/"]');
    await birdReview.click();
    await detail.getByText('也在等小冬').waitFor();
    s.call('updateMember', { actorId: reviewerId, memberId: reviewerId, packId: bird.packId,
      activity: 'review', expectedRevision: 1 });
    await birdReview.waitFor({ state: 'detached', timeout: 7500 });
    assert.equal(await p.locator('.k-review').count(), 2);
    assert.equal(await reviewer.count(), 1);
    await reviewer.getByText(/验收中 1 项.*待验收 2 项/s).waitFor();
    await verifyWaitCoverage(p);
    await p.locator('.k-result[aria-pressed=true]').waitFor();
    assert.equal(await p.locator('.wait-times time').count(), 1);
    assert.doesNotMatch(await p.locator('.wait-area').innerText(), /等待记录|更多记录|已结束/);
    assert.match(await detail.innerText(), /小海鸥起飞和落地动作/);
    await detail.getByText('验收用时').waitFor();
    await shot('reviewer');
    assert.ok(await p.locator('.wait-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth));
    if (process.env.AGENTOFFICE_SCREENSHOTS) {
      await p.getByRole('switch', { name: '深色模式' }).click();
      await p.mouse.move(5, 5);
      await resize([1510, 948]);
      await shot('reviewer-wide');
    }
    await verifyViewer(p);
    await visit('任务');
    await p.locator('.task .wait-line').first().waitFor();
    await visit('组织架构');
    await p.locator('.wait-path').first().waitFor();
    const projectId = s.call('getPack', scene).projectId;
    const actorId = s.call('snapshot', { projectId }).project.leadId;
    s.call('updatePack', { actorId, packId: handover.packId, dependsOn: [] });
    await box(final).waitFor({ timeout: 7500 });
    assert.equal(await box(handover).count(), 0);
    assert.match(await p.locator('.k-dependency').innerText(), /1小时15分/);
    s.call('updatePack', { actorId, packId: final.packId, dependsOn: [] });
    s.call('updatePack', { actorId, packId: scene.packId, writeScope: '对照图', readOnlyScope: '正式页' });
    for (const { packId } of [bird, bridge, film])
      s.call('reviewPack', { packId, actorId: reviewerId, accept: true, expectedRevision: 1 });
    // No explicit blockers remain. Show each assignment once and share
    // the task cards with leads waiting on the same delivery.
    await p.locator('.waiting-members h3').getByText('等待中的成员（5）').waitFor({ timeout: 7500 });
    await verifyWaitCoverage(p);
    assert.equal(await p.locator('.wait-path').count(), 5);
    assert.equal(await p.locator('.wait-wires [data-context]').count(), 5);
    assert.equal(await p.locator('.k-assigned .wait-duration').count(), 2);
    assert.equal(await p.locator('.k-department .wait-duration,.k-project .wait-duration').count(), 0);
    assert.equal(await p.locator('.wait-graph [data-task]').count(), 2);
    assert.deepEqual((await p.locator('.waiting-members b').allTextContents()).sort(),
      ['青禾', '小秋', '小陆', '小周', '小陈'].sort());
    // A stage change releases the execution slot without creating a dependency.
    s.call('updatePack', { actorId, packId: handover.packId, phases: ['development', 'build'] });
    const started = s.call('startPack', handover);
    s.call('progressPack', { ...handover, expectedUpdatedAt: started.updatedAt, progress: 52,
      nextPhase: 'build', nextAction: '核对海岸场景后生成离线包' });
    const worker = mockSession('task_complete', 'xhigh');
    s.call('updateMember', { memberId: actorId, sessionId: mockSession('task_started', 'high').id });
    s.call('updateMember', { memberId: scene.actorId, sessionId: worker.id });
    await p.locator('.waiting-members h3').getByText('等待中的成员（4）').waitFor({ timeout: 7500 });
    await p.locator('.waiting-members').getByText('小陈', { exact: true }).click();
    await detail.getByText('核对海岸场景后生成离线包').waitFor();
    assert.equal(await box(final).count(), 0);
    assert.match(await box(handover).innerText(), /构建.*52%/s);
    await p.locator('.k-assigned[aria-pressed=true] .wait-duration').waitFor();
    assert.ok(await p.locator('.wait-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth));
    if (process.env.AGENTOFFICE_SCREENSHOTS) {
      await p.mouse.move(5, 5);
      await p.screenshot({ path: path.join(root, 'work', 'waits-pending.png'), animations: 'disabled' });
    }
    await resize([1024, 720]);
    assert.ok(await p.locator('.wait-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth));
    assert.ok(await p.locator('.wait-viewport').evaluate((el) => el.scrollWidth <= el.clientWidth));
    await shot('pending-narrow');
    s.call('startPack', scene);
    worker.append('task_started');
    await p.locator('.waiting-members h3').getByText('等待中的成员（3）').waitFor({ timeout: 7500 });
    assert.deepEqual((await p.locator('.waiting-members b').allTextContents()).sort(), ['小秋', '小陆', '小陈'].sort());
    assert.equal(await p.locator('.k-department').count(), 2);
    assert.equal(await p.locator('.k-assigned').count(), 1);
    await resize([1510, 948]);
    await shot('pending-started');
    await p.locator('.waiting-members button').filter({ hasText: '小秋' }).click();
    await detail.locator('.boxlink').getByText('海边广场的旗帜与风动效果').waitFor();
    assert.equal(await detail.locator('.wait-duration').count(), 0);
    // A newly recorded dependency must extend the lead's existing path.
    s.call('updatePack', { actorId, packId: handover.packId, dependsOn: [scene.packId] });
    await p.locator('.k-dependency').waitFor({ timeout: 7500 });
    await verifyWaitCoverage(p);
    await p.locator('.waiting-members button').filter({ hasText: '小陆' }).click();
    await detail.getByText('等小周的任务通过验收').waitFor();
    await detail.locator('.wait-follow').getByText('海边广场的旗帜与风动效果').waitFor();
    assert.equal(await detail.locator('.wait-big').count(), 0);
    assert.equal(await detail.locator('.wait-follow .wait-duration').count(), 1);
    assert.equal(await p.locator('.wait-path[data-traced]').count(), 2);
    if (process.env.AGENTOFFICE_SCREENSHOTS) {
      await p.mouse.move(5, 5);
      await p.screenshot({ path: path.join(root, 'work', 'waits-lead.png'), animations: 'disabled' });
    }
    await detail.locator('.wait-follow').click();
    await p.locator('.k-dependency[aria-pressed=true]').waitFor();
    worker.append('task_complete');
    for (const task of [scene, handover, final]) {
      if (task !== scene) s.call('startPack', task);
      s.call('submitPack', { ...task, output: '已交付' });
      s.call('reviewPack', { packId: task.packId, actorId: reviewerId, accept: true, expectedRevision: 1 });
    }
    await p.locator('.wait-clear').waitFor({ timeout: 7500 });
    await shot('clear');
    await visit('任务');
    await visit('组织架构');
    await p.locator('.wait-clear').waitFor();
    assert.equal(await p.locator('.wait-board,.wait-inspector').count(), 0);
  } finally { s.close(); }
}

async function verifyViewer(p) {
  const controls = await p
    .locator('button, [role="button"], [role="menuitem"], select')
    .evaluateAll((list) =>
      list.map((el) => [el.innerText, el.title, el.getAttribute('aria-label')].join(' ')).join('\n'),
    );
  assert.doesNotMatch(
    controls,
    /新建|添加成员|创建部门|分配任务|编辑|修改成员|归档项目|恢复项目|切换休眠|唤醒|提交汇报|标为已读|整理后上报|交给 Codex|开始任务|更新进度|验收通过|退回修改|一键接入|修复接入|组队指令|高负载任务上限|恢复条目|用此版本编辑/,
  );
  assert.equal(await p.locator('textarea,[contenteditable=true],dialog[open] form').count(), 0);
}
async function verifyBoundary(p) {
  for (const action of [
    'write',
    'limits',
    'setup',
    'delegate',
    'stop',
    'cancel',
    'updateMember',
    'reviewPack',
    'report',
    'openReport',
    'saveContext',
  ]) {
    const error = await p.evaluate(async (action) => {
      try {
        await window.office.call(action, {
          op: 'createProject',
          args: { name: '禁止写入', leadName: '甲' },
          maxHeavy: 2,
        });
      } catch (e) {
        return e.message;
      }
    }, action);
    assert.match(error, /仅支持查看/, action);
  }
}

async function verifySetupPrompt(app, p, projectId) {
  const capture = await app.evaluateHandle(({ clipboard }) => {
    const write = clipboard.writeText;
    let value;
    clipboard.writeText = (text) => {
      value = text;
    };
    return {
      read: () => value,
      restore: () => {
        clipboard.writeText = write;
      },
    };
  });
  try {
    const setup = p.locator('.setup-panel');
    const ready = await setup.getByText('已注册', { exact: true }).isVisible();
    const label = ready ? '验证提示词' : '接入提示词';
    await setup.getByRole('button', { name: '复制' + label, exact: true }).click();
    await p
      .locator('.toast')
      .getByText('已复制' + label, { exact: false })
      .waitFor();
    const copied = await capture.evaluate((c) => c.read());
    const toggle = setup.getByText('预览' + label, { exact: true });
    await toggle.click();
    assert.equal(copied, await setup.locator('.longtext').innerText());
    if (ready) assert.doesNotMatch(copied, /setup\.cjs|--apply/);
    else {
      const file = path.join(await app.evaluate(({ app }) => app.getAppPath()), 'bridge', 'setup.cjs');
      assert.ok(fs.existsSync(file));
      assert.ok(copied.includes("'" + file.replaceAll("'", "''") + "' --apply"));
    }
    assert.match(copied, /当前会话原生调用.*agentoffice.*list.*只读.*guide.*runtime.revision.*勿中断工作/);
    assert.doesNotMatch(copied, /\n|mcp (add|remove)|config\.toml|createProject|undefined|浮岛物语/);
    assert.ok(await setup.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await toggle.click();
    await verifyViewer(p);
    if (projectId) assert.match(await p.locator('.team-panel').innerText(), /已绑定 0 \/ 4 人/);
    const query = await p.locator('.codeblock code').filter({ hasText: '不创建会话或启动任务' }).innerText();
    assert.match(query, /只读/);
    if (projectId) assert.ok(query.includes(projectId));
    await setup.scrollIntoViewIfNeeded();
  } finally {
    await capture.evaluate((c) => c.restore());
    await capture.dispose();
  }
}

async function verifyTheme(p, theme) {
  const dark = theme === 'dark';
  const label = dark ? '深色' : '浅色';
  const control = p.getByRole('switch', { name: '深色模式', checked: dark });
  await control.waitFor();
  await p.waitForFunction(() => {
    const button = document.querySelector('.theme-switch');
    const transform = getComputedStyle(button.querySelector('.theme-thumb')).transform;
    return (
      getComputedStyle(button.lastElementChild).opacity === '1' &&
      (transform === 'none' || Math.abs(new DOMMatrixReadOnly(transform).m41) < 1)
    );
  });
  assert.equal(await control.innerText(), label);
  assert.equal(
    await control.getAttribute('title'),
    '当前为' + label + '模式，点击切换至' + (dark ? '浅色' : '深色') + '模式',
  );
  const info = await control.evaluate((button) => {
    const box = button.getBoundingClientRect();
    const search = document.querySelector('.findbtn').getBoundingClientRect();
    const icon = button.querySelector('svg').getBoundingClientRect();
    return {
      theme: document.documentElement.dataset.theme,
      saved: localStorage.getItem('office-theme'),
      iconRight: icon.x + icon.width / 2 > box.x + box.width / 2,
      centered: Math.abs(icon.y + icon.height / 2 - box.y - box.height / 2) <= 1,
      fits:
        box.height === search.height &&
        box.y === search.y &&
        box.x > search.right &&
        button.scrollWidth <= button.clientWidth,
    };
  });
  assert.deepEqual(info, { theme, saved: theme, iconRight: dark, centered: true, fits: true });
}

// A filter can be present but translate the whole backdrop if its map has
// zero size. Compare a grid through the real card with and without refraction.
async function verifyLightLens(app, p) {
  const card = p.locator('.root-employee');
  const warp = p.locator('#role-lens feDisplacementMap');
  const scale = await warp.getAttribute('scale');
  const sheet = await p.addStyleTag({ content: `
    .map-area { background: repeating-linear-gradient(0deg, transparent 0 11px, #237 11px 13px),
      repeating-linear-gradient(90deg, #fff 0 11px, #a42 11px 13px) !important; }
    .root-employee { background: transparent !important; transition: none !important; }
    .root-employee > * { visibility: hidden; }
  ` });
  try {
    const capture = async () => (await card.screenshot({ scale: 'css' })).toString('base64');
    const bent = await capture();
    await warp.evaluate((el) => el.setAttribute('scale', '0'));
    const flat = await capture();
    const delta = await app.evaluate(({ nativeImage }, pair) => {
      const [a, b] = pair.map((s) => nativeImage.createFromBuffer(Buffer.from(s, 'base64')));
      const { width, height } = a.getSize();
      const first = a.toBitmap(), second = b.toBitmap();
      const changed = { center: 0, rim: 0 };
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = 4 * (y * width + x) + 1;
          if (Math.abs(first[i] - second[i]) < 24) continue;
          const inside = Math.min(x / width, y / height, 1 - x / width, 1 - y / height) > 0.2;
          changed[inside ? 'center' : 'rim']++;
        }
      }
      return changed;
    }, [bent, flat]);
    assert.ok(delta.rim > 20, 'Light glass should refract the background near the rim');
    assert.equal(delta.center, 0, 'The center of the card should stay flat');
  } finally {
    await warp.evaluate((el, value) => el.setAttribute('scale', value), scale);
    await sheet.evaluate((el) => el.remove());
  }
}

async function verifyAccent(app, p, mode, width) {
  const trigger = p.getByRole('button', { name: '主题色', exact: true });
  const panel = p.locator('#accent-panel');
  await trigger.click();
  await panel.waitFor();
  const box = await panel.boundingBox();
  assert.ok(box.x >= 0 && box.y >= 38 && box.x + box.width <= width, 'Palette must stay inside the window');
  const current = () => p.evaluate(() => document.documentElement.dataset.accent);
  assert.equal(await current(), 'gold');
  const glass = panel.getByRole('switch', { name: '角色卡片液态玻璃' });
  const allowed = await glass.isEnabled();
  const material = () => p.locator('.root-employee').evaluate((el) => getComputedStyle(el).backdropFilter);
  const bounds = () => p.locator('.tree .member').evaluateAll((cards) =>
    cards.map((el) => el.getBoundingClientRect().toJSON()));
  assert.equal(await glass.getAttribute('aria-checked'), String(allowed));
  assert.equal(await p.locator('.tree .role-glass').count(), await p.locator('.tree .member').count());
  if (process.env.AGENTOFFICE_SCREENSHOTS && width === 1510)
    await p.screenshot({ path: path.join(root, 'work', 'palette-' + mode + '.png') });
  if (allowed) {
    const filter = await material();
    assert.match(filter, /blur/);
    assert.equal(filter.includes('#role-lens'), mode === 'light');
    assert.equal(await p.locator('#role-lens feDisplacementMap').count(), 1);
    const before = await bounds();
    await glass.press('Space');
    assert.deepEqual(await bounds(), before, 'Switching the card material must not resize the chart');
  }
  assert.equal(await material(), 'none');
  const presets = panel.locator('.accent-option');
  assert.equal(await presets.count(), 6);
  const fills = new Set();
  for (const option of await presets.all()) {
    await option.click();
    const fill = await p.locator('.team-progress .steps i').first().evaluate((el) => getComputedStyle(el).backgroundImage);
    assert.match(fill, /linear-gradient/);
    fills.add(fill);
    if (process.env.AGENTOFFICE_SCREENSHOTS && width === 1510 && (await current()) === 'blue')
      await p.screenshot({ path: path.join(root, 'work', 'blue-' + mode + '.png') });
  }
  assert.equal(fills.size, 6);
  const hex = panel.getByLabel('十六进制颜色值');
  await hex.fill('oops');
  assert.equal(await current(), 'iris');
  await panel.getByRole('alert').waitFor();
  for (const value of ['#ffffff', '000000', '#974cab']) {
    await hex.fill(value);
    assert.equal(await current(), 'custom');
    assert.equal(await panel.getByLabel('选取自定义颜色').inputValue(), '#' + value.slice(-6));
    const ratio = await p.evaluate(() => {
      const ctx = document.createElement('canvas').getContext('2d');
      function luminance(color) {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, (x) =>
          x < 11 ? x / 3294.6 : ((x / 255 + 0.055) / 1.055) ** 2.4,
        );
        return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
      }
      const ink = luminance(getComputedStyle(document.querySelector('.navlink.active')).color);
      const bg = luminance(getComputedStyle(document.querySelector('.navlink.active i')).backgroundColor);
      return Math.max(ink / bg, bg / ink);
    });
    assert.ok(ratio >= 4.5, mode + ' ' + value + ' contrast ' + ratio);
  }
  await panel.getByText('恢复默认').click();
  assert.equal(await current(), 'gold');
  if (allowed) {
    assert.equal(await p.evaluate(() => JSON.parse(localStorage.getItem('office-accent')).glass), false);
    await glass.click();
    assert.match(await material(), /blur/);
  }
  await p.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  const followsPointer = await p.evaluate(() => matchMedia('(hover: hover) and (prefers-reduced-motion: no-preference)').matches);
  if (allowed && followsPointer) {
    const card = p.locator('.root-employee');
    await card.hover();
    const rect = await card.boundingBox();
    for (const direction of [-1, 1]) {
      await p.mouse.move(rect.x + rect.width * (0.5 + direction * 0.3), rect.y + rect.height / 2, { steps: 3 });
      await p.waitForFunction((sign) => {
        const style = getComputedStyle(document.querySelector('.root-employee .lens-glint'));
        return style.pointerEvents === 'none' && style.opacity === '1' && new DOMMatrixReadOnly(style.transform).m41 * sign > 10;
      }, direction, { timeout: 2500 });
    }
    assert.deepEqual(await card.boundingBox(), rect);
    await p.locator('.pagehead h1').hover();
  }
  if (allowed && mode === 'light' && width === 1510) await verifyLightLens(app, p);
}

// A centered flex box can still put the visible Chinese glyphs above the icon.
async function verifyWaitingLabel(app, p) {
  const label = p.locator('.tree .member > .s-waiting').last();
  const width = await label.locator('svg').evaluate((el) => el.getBoundingClientRect().width);
  const png = await label.screenshot({ animations: 'disabled', scale: 'css' });
  const offset = await app.evaluate(({ nativeImage }, { png, split }) => {
    const img = nativeImage.createFromBuffer(Buffer.from(png, 'base64'));
    const { width, height } = img.getSize();
    const pixels = img.toBitmap();
    const midline = (start, end) => {
      let top = height, bottom = -1;
      for (let y = 0; y < height; y++) {
        const gap = 4 * (y * width + split);
        for (let x = start; x < end; x++) {
          const j = 4 * (y * width + x);
          if (Math.abs(pixels[j + 2] - pixels[gap + 2]) < 55) continue;
          top = Math.min(top, y);
          bottom = y;
          break;
        }
      }
      if (bottom <= top) throw Error('No visible status pixels');
      return (top + bottom) / 2;
    };
    return Math.abs(midline(0, split) - midline(split, width));
  }, { png: png.toString('base64'), split: Math.round(width + 2) });
  assert.ok(offset <= 1, 'Hourglass and label differ by ' + offset + ' px');
}

// Check actual progress, including layers mounted later in the inspector or a new view.
async function verifySweepSync(p) {
  await p.waitForFunction(() => {
    const layers = [...document.querySelectorAll('.work-sheen')];
    return layers.length > 1 && layers.every((layer) => {
      const anim = layer.getAnimations({ subtree: true }).find((a) => a.animationName === 'work-sweep');
      if (anim?.playState !== 'running' || anim.startTime === null) return false;
      const { progress, duration } = anim.effect.getComputedTiming();
      const expected = (document.timeline.currentTime % duration) / duration;
      return Math.abs(progress - expected) < 0.00001;
    });
  });
}

async function verifySweep(card, view) {
  const sheen = card.locator(':scope > .work-sheen');
  const sweep = await sheen.evaluate((layer) => {
    const anim = layer.getAnimations({ subtree: true }).find((a) => a.animationName === 'work-sweep');
    const style = getComputedStyle(layer);
    const band = getComputedStyle(layer, '::before').backgroundImage;
    const colors = [...band.matchAll(/rgba?\((\d+), (\d+), (\d+)/g)];
    return {
      transparent: style.backgroundImage === 'none' && style.backgroundColor === 'rgba(0, 0, 0, 0)',
      neutral: colors.length > 1 && colors.every(([, r, g, b]) => r === g && g === b),
      hidden: layer.ariaHidden, events: style.pointerEvents, overflow: style.overflow,
      behind: Number(style.zIndex) < 0, loops: anim?.effect.getTiming().iterations === Infinity,
    };
  });
  assert.deepEqual(sweep, {
    transparent: true, neutral: true, hidden: 'true', events: 'none', overflow: 'clip', behind: true, loops: true,
  });
  const { positions, startTime } = await sheen.evaluate(async (layer) => {
    const anim = layer.getAnimations({ subtree: true })[0];
    const { startTime } = anim;
    const { duration } = anim.effect.getTiming();
    anim.pause();
    await anim.ready;
    const positions = [0, 0.42, 0.85, 0.3].map((phase) => {
      anim.currentTime = duration * phase;
      const band = getComputedStyle(layer, '::before');
      if (phase === 0.85 && band.opacity !== '0') throw Error('Reflection visible between sweeps');
      if (phase === 0.3 && Number(band.opacity) !== 0.4) throw Error('Unexpected reflection strength during sweep');
      const matrix = new DOMMatrixReadOnly(band.transform);
      return matrix.m41 / layer.clientWidth;
    });
    return { positions, startTime };
  });
  const [start, right, end, middle] = positions;
  assert.ok(start < -1 && right > 0 && end > 1 && Math.abs(middle) < 0.2, view);
  if (process.env.AGENTOFFICE_SCREENSHOTS) {
    const theme = await card.evaluate((el) => el.ownerDocument.documentElement.dataset.theme);
    await card.screenshot({ path: path.join(root, 'work', 'sheen-' + view + '-' + theme + '.png') });
  }
  await sheen.evaluate((layer, start) => {
    layer.getAnimations({ subtree: true })[0].startTime = start;
  }, startTime);
}

async function verifyMemberActivity(app, p, worker) {
  const readActivity = (selector) =>
    p.locator(selector).evaluateAll((icons) =>
      icons.map((icon) => {
        const label = icon.parentElement;
        const { top, height } = icon.getBoundingClientRect();
        const box = label.getBoundingClientRect();
        return {
          text: label.textContent,
          fits: label.scrollWidth <= label.clientWidth && Math.abs(top + height / 2 - box.top - box.height / 2) < 1,
          loops: icon.getAnimations({ subtree: true }).map((a) => a.animationName).sort(),
        };
      }),
    );
  await p.emulateMedia({ reducedMotion: 'no-preference' });
  const zoom = p.locator('.zoomtools .mono');
  await zoom.click();
  assert.equal(await zoom.innerText(), '100%');
  await verifyWaitingLabel(app, p);
  await p.getByTitle('放大', { exact: true }).click();
  assert.equal(await zoom.innerText(), '110%');
  await p.getByTitle('显示完整架构图').click();
  await p.waitForFunction(() => {
    const area = document.querySelector('.canvas-scroll');
    return area.scrollWidth <= area.clientWidth + 1 && area.scrollHeight <= area.clientHeight + 1;
  });
  await zoom.click();
  assert.equal(await zoom.innerText(), '100%');
  const cards = await readActivity('.tree .member-activity');
  const activeCount = cards.filter((c) => c.text === '工作中').length;
  assert.equal(await p.locator('.tree .work-sheen').count(), activeCount);
  assert.equal(await p.locator('.member:not(:has(.s-working)) .work-sheen').count(), 0);
  await verifySweepSync(p);
  await verifySweep(worker, 'card');
  assert.ok(cards.some((c) => c.text === '工作中') && cards.some((c) => c.text === '等待中'));
  const working = await worker.evaluate((el) => ({
    label: getComputedStyle(el.querySelector('.status')).color,
    bars: getComputedStyle(el.querySelector('.work-bars rect')).fill,
    dot: getComputedStyle(el.querySelector('.dot')).backgroundColor,
    task: getComputedStyle(el.querySelector('.current-work')).color,
  }));
  assert.equal(working.label, working.bars);
  assert.equal(working.dot, working.task);
  assert.notEqual(working.label, working.task);
  // Every remaining member in the demo has an open personal or team task.
  assert.equal(cards.length, await p.locator('.tree .member').count());
  const sand = await p.locator('.tree .hourglass').first().evaluate((el) =>
    el.getAnimations({ subtree: true }).map((a) => a.effect.getTiming().duration),
  );
  assert.deepEqual(sand, [3200, 3200, 3200, 3200]);
  for (const card of cards) {
    assert.ok(card.fits, card.text);
    assert.deepEqual(
      card.loops,
      card.text === '工作中'
        ? ['work-beat', 'work-beat', 'work-beat']
        : ['glass-turn', 'sand-drain', 'sand-fill', 'sand-flow'],
    );
  }
  assert.equal(await p.locator('.tree .member-activity:not([aria-hidden="true"])').count(), 0);
  await worker.click();
  await p.locator('.inspector .work-bars').waitFor();
  await verifySweepSync(p);
  await verifySweep(p.locator('.inspector .boxlink:has(.s-working)').first(), 'detail');
  assert.equal(await p.locator('.inspector .boxlink .member-activity').count(), 0);
  await p.getByRole('button', { name: '成员列表', exact: true }).click();
  assert.doesNotMatch(await p.locator('.row-table').innerText(), /推理强度|建议强度|xhigh/);
  const rows = await readActivity('.listrow .member-activity');
  assert.equal(await p.locator('.listrow .work-sheen').count(), activeCount);
  await verifySweepSync(p);
  assert.equal(rows.length, cards.length);
  assert.ok(rows.every((row) => row.fits));
  await p.locator('.listrow').filter({ has: p.locator('.hourglass') }).first().click();
  await p.locator('.inspector .hourglass').waitFor();
  await p.emulateMedia({ reducedMotion: 'reduce' });
  assert.ok(await p.locator('.work-sheen').evaluateAll((layers) =>
    layers.length > 0 && layers.every((layer) => !layer.getAnimations({ subtree: true }).length)));
  const reduced = await readActivity('.member-activity');
  assert.equal(reduced.length, rows.length + 1);
  assert.ok(reduced.every((row) => row.fits && !row.loops.length));
  await p.emulateMedia({ reducedMotion: null });
  await p.getByRole('button', { name: '架构图', exact: true }).click();
  await p.getByTitle('显示完整架构图').click();
}

async function expectFullTree(p) {
  await p.waitForFunction(() => {
    const area = document.querySelector('.canvas-scroll');
    return area && area.scrollWidth <= area.clientWidth + 1 && area.scrollHeight <= area.clientHeight + 1;
  });
}

function tabFixture() {
  const s = new Store(db);
  try {
    const archive = s.call('createProject', { name: '样机测试' });
    s.call('updateProject', { projectId: archive.id, archived: true });
    const town = s.call('createProject', {
      name: '晴空小镇 · 海岸步道', description: '为游客设计一条海岸步行路线，标出沿途的观景台、便利店和公交站。',
    });
    s.call('createDepartment', { projectId: town.id, name: '路线设计' });
    s.call('createProject', {
      name: '墨册', description: '整理一套插画作品集。第一阶段制作封面、目录和可以按主题浏览的缩略图。',
    });
  } finally { s.close(); }
}

async function verifyNotifications(app, p, visit) {
  // Intercept the native boundary. Never register the test executable with
  // Windows or send a test message to the user's desktop.
  const notices = await app.evaluateHandle(({ app }) => {
    const sent = [];
    const entry = process.getBuiltinModule('node:path').join(app.getAppPath(), 'main.cjs');
    const load = process.getBuiltinModule('node:module').createRequire(entry);
    load('./core/notifications.cjs').createNotification = (options) => {
      const notice = new (load('node:events').EventEmitter)();
      notice.options = options;
      notice.show = () => sent.push(notice);
      return notice;
    };
    return sent;
  });
  const { invoke } = require('../bridge/tools.cjs');
  const s = new Store(db);
  try {
    const town = s.call('list').find((x) => x.name.includes('晴空小镇'));
    const sender = { actorId: town.leadId, fromId: town.leadId };
    const tab = p.getByRole('tab', { name: town.name });
    await tab.click();
    await visit('汇报收件箱');
    await p.getByLabel('只看未读').check();
    await p.getByRole('button', { name: '关闭标签页 ' + town.name }).click();
    await tab.waitFor({ state: 'detached' });
    const manager = s.call('snapshot', { projectId: town.id }).departments[0].leadId;
    invoke(s, 'report', { actorId: manager, fromId: manager, text: '部门交付完成。' });
    invoke(s, 'report', { ...sender, text: '核心功能已完成，等待验收。', level: 'urgent' });
    const receipt = invoke(s, 'report', { ...sender, text: '桥面修复已验证。', completed: true });
    const until = Date.now() + 6500;
    while (Date.now() < until && !(await notices.evaluate((sent) => sent.length))) await p.waitForTimeout(120);
    const sent = await notices.evaluate((rows) => rows.map((n) => n.options));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].title, town.name + ' · 任务已完成');
    assert.doesNotMatch(sent[0].body, /桥面修复/);
    assert.equal(await tab.count(), 0);
    await notices.evaluate((rows) => rows[0].emit('click'));
    await p.getByRole('tab', { name: town.name, selected: true }).waitFor();
    const report = p.locator('.report:focus');
    await report.waitFor();
    assert.match(await report.innerText(), /任务完成.*桥面修复已验证/s);
    assert.equal(await p.getByLabel('只看未读').isChecked(), false);
    assert.equal(s.call('snapshot', { projectId: town.id }).reports.find((r) => r.id === receipt.id).read, false);
    invoke(s, 'report', { ...sender, text: '下一批正在安排。' });
    await p.getByText('下一批正在安排。').waitFor();
    assert.equal(await notices.evaluate((rows) => rows.length), 1);
  } finally { s.close(); }
}

async function verifyCovers(p, visit) {
  const { invoke } = require('../bridge/tools.cjs');
  const s = new Store(db);
  try {
    const project = s.call('list').find((x) => x.name === '墨册');
    const set = (args) => invoke(s, 'setProjectCover', { projectId: project.id, actorId: project.leadId, ...args });
    const card = p.locator('.project-tile').filter({ hasText: project.name });
    const overview = p.locator('.scenery');
    const wait = { timeout: 6500 };
    async function check(parent, info) {
      const img = parent.locator('img.project-cover[src$="' + info.revision + '"]');
      await img.waitFor(wait);
      const actual = await img.evaluate(async (el) => {
        await el.decode();
        const { width, height } = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return { w: el.naturalWidth, h: el.naturalHeight, aspect: Math.round(width / height * 100), fit: style.objectFit,
          centered: style.objectPosition, src: el.src };
      });
      assert.deepEqual(actual, {
        w: info.width, h: info.height, aspect: 300, fit: 'cover', centered: '50% 50%',
        src: 'agentoffice-cover://local/' + project.id + '/' + info.revision,
      });
    }
    await p.getByRole('tab', { name: project.name }).click();
    await overview.locator('canvas').waitFor();
    const png = set({ imagePath: path.join(root, 'icon.png') }).cover;
    await check(overview, png);
    await visit('项目列表');
    await check(card, png);
    const other = p.locator('.project-tile').filter({ hasText: '晴空小镇' });
    await other.locator('canvas').waitFor();
    const samples = await p.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 320;
      const c = canvas.getContext('2d');
      c.fillStyle = '#3f4279';
      c.fillRect(0, 0, 640, 320);
      c.fillStyle = '#f7c574';
      c.fillRect(0, 140, 640, 40);
      return [canvas.toDataURL('image/jpeg'), canvas.toDataURL('image/webp')];
    });
    const jpg = set({ imageBase64: samples[0] }).cover;
    assert.equal(jpg.mimeType, 'image/jpeg');
    await check(card, jpg);
    const webp = set({ imageBase64: samples[1] }).cover;
    assert.equal(webp.mimeType, 'image/webp');
    await check(card, webp);
    await card.click();
    await check(overview, webp);
    await p.reload();
    await check(overview, webp);
    if (process.env.AGENTOFFICE_SCREENSHOTS)
      await overview.screenshot({ path: path.join(root, 'work', 'cover.png') });
    set({ clear: true });
    await overview.locator('canvas').waitFor(wait);
    await visit('项目列表');
    await card.locator('canvas').waitFor();
    assert.equal(await p.locator('img.project-cover').count(), 0);
    await verifyViewer(p);
  } finally { s.close(); }
}

async function verifyProjectTabs(app, p, visit) {
  const town = '晴空小镇 · 海岸步道', ink = '墨册';
  const tab = (name) => p.getByRole('tab', { name, exact: true });
  const active = (name) => p.getByRole('tab', { name, exact: true, selected: true }).waitFor();
  const order = () => p.locator('.project-tab [role=tab]').evaluateAll((els) => els.map((el) => el.ariaLabel));
  const openProject = p.getByRole('button', { name: '打开项目', exact: true });
  const search = p.getByPlaceholder('搜索任务');
  const settle = () => p.waitForFunction(() => {
    const buttons = document.querySelectorAll('.project-tab, .navlink.active i');
    return [...buttons].every((el) => getComputedStyle(el).transform === 'none') &&
      !document.querySelector('.appear')?.getAnimations().length;
  });
  const capture = async (name, height) => {
    if (!process.env.AGENTOFFICE_SCREENSHOTS) return;
    await p.mouse.move(12, 12);
    await p.evaluate(() => document.fonts.ready);
    await settle();
    await p.screenshot({
      path: path.join(root, 'work', 'project-tabs' + name + '.png'),
      clip: { x: 0, y: 0, width: await p.evaluate(() => innerWidth), height },
    });
  };
  await tab(ink).waitFor();
  assert.deepEqual((await order()).sort(), [ink, town].sort());
  await tab(ink).click();
  await visit('项目列表');
  await p.locator('.project-tile .sample').waitFor();
  await capture('', 598);
  await p.getByRole('switch', { name: '深色模式' }).click();
  await verifyTheme(p, 'light');
  await capture('-light', 155);
  await p.getByRole('switch', { name: '深色模式' }).click();
  await verifyTheme(p, 'dark');
  await p.locator('.project-tile').filter({ hasText: town }).click();
  await active(town);
  await p.locator('.zoomtools .mono').click();
  await p.getByRole('button', { name: '缩小', exact: true }).click();
  await p.locator('.zoomtools .mono', { hasText: '90%' }).waitFor();
  await p.getByRole('button', { name: '成员列表' }).click();
  await tab(ink).click();
  await visit('任务');
  await search.fill('只看墨册');
  await p.keyboard.press('Control+Tab');
  await active(town);
  await p.getByRole('button', { name: '成员列表', pressed: true }).waitFor();
  await p.getByRole('button', { name: '架构图', exact: true }).click();
  assert.equal(await p.locator('.zoomtools .mono').innerText(), '90%');
  await visit('任务');
  assert.equal(await search.inputValue(), '');
  await p.keyboard.press('Control+Shift+Tab');
  await active(ink);
  assert.equal(await search.inputValue(), '只看墨册');
  await p.keyboard.press('Control+t');
  const input = p.getByRole('textbox', { name: '查找项目' });
  await input.waitFor();
  await p.waitForFunction(() => document.activeElement.ariaLabel === '查找项目');
  await capture('-picker', 405);
  await input.fill('样机');
  await input.press('Enter');
  await active('样机测试');
  await tab('样机测试').getByText('已归档').waitFor();
  await openProject.click();
  await p.locator('#project-picker button').filter({ hasText: ink }).click();
  assert.equal((await order()).length, 3);
  await tab('样机测试').click({ button: 'middle' });
  await active(ink);
  assert.equal((await order()).length, 2);
  const before = await order();
  const first = await tab(before[0]).boundingBox(), second = await tab(before[1]).boundingBox();
  await p.mouse.move(first.x + 40, first.y + 15);
  await p.mouse.down();
  await p.mouse.move(second.x + 56, second.y + 15, { steps: 8 });
  await p.mouse.up();
  assert.deepEqual(await order(), before.reverse());
  await p.keyboard.press('Control+1');
  await active(before[0]);
  await p.reload();
  await active(before[0]);
  assert.deepEqual(await order(), before);
  await p.keyboard.press('Control+Shift+t');
  await active('样机测试');
  await tab(before[0]).click({ button: 'right' });
  await p.getByRole('button', { name: '关闭右侧标签页' }).click();
  assert.deepEqual(await order(), [before[0]]);
  await p.keyboard.press('Control+w');
  await p.locator('.project-tile').first().waitFor();
  assert.deepEqual(await order(), []);
  assert.equal(await p.locator('.project-tile .sample').count(), 0);
  await p.reload();
  await p.locator('.project-tile').first().waitFor();
  assert.deepEqual(await order(), []);
  await p.keyboard.press('Control+Shift+t');
  await active(before[0]);
  await openProject.click();
  await p.locator('#project-picker button').filter({ hasText: '浮岛物语' }).click();
  await active('浮岛物语');
  await p.getByRole('button', { name: '关闭标签页 浮岛物语' }).click();
  await active(before[0]);

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 680));
  const s = new Store(db);
  try {
    for (let i = 0; i < 9; i++) s.call('createProject', { name: '工作区 ' + i + ' 的超长项目名称测试' });
  } finally { s.close(); }
  await p.getByRole('button', { name: '刷新项目数据' }).click();
  await p.waitForFunction(() => document.querySelectorAll('.project-tab').length === 10);
  await active(before[0]);
  await p.keyboard.press('Control+9');
  await settle();
  await p.waitForFunction(() => {
    const strip = document.querySelector('.project-strip');
    const tab = strip.querySelector('[aria-selected=true]').getBoundingClientRect();
    return strip.scrollLeft > 0 && tab.right <= strip.getBoundingClientRect().right + 1 &&
      tab.left >= strip.getBoundingClientRect().left - 1;
  });
  await capture('-narrow', 135);
  assert.ok(await p.evaluate(() => {
    const right = (sel) => document.querySelector(sel).getBoundingClientRect().right;
    return right('#open-project') < document.querySelector('.findbtn').getBoundingClientRect().left &&
      right('.titlebar > .ml-auto') <= innerWidth - 140;
  }));
  const strip = p.locator('.project-strip');
  const offset = await strip.evaluate((el) => el.scrollLeft);
  await p.getByRole('button', { name: '向左滚动标签页' }).click();
  assert.ok(await strip.evaluate((el) => el.scrollLeft) < offset);
  await p.keyboard.press('Control+1');
  await active(before[0]);
  await p.waitForFunction(() => document.querySelector('.project-strip').scrollLeft === 0);
  await tab(before[0]).click({ button: 'right' });
  await p.getByRole('button', { name: '关闭其他标签页' }).click();
  assert.deepEqual(await order(), [before[0]]);
  assert.equal(await p.getByRole('button', { name: '向左滚动标签页' }).count(), 0);
  await verifyViewer(p);
}

async function verifyWheelZoom(p) {
  const zoom = p.locator('.zoomtools .mono');
  const canvas = p.locator('.canvas-scroll');
  const expectScale = (pct) =>
    p.waitForFunction((value) => document.querySelector('.zoomtools .mono').textContent === value, pct + '%');
  const wheelAt = async (el, delta) => {
    const box = await el.boundingBox();
    await p.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.55);
    await p.mouse.wheel(0, delta);
  };
  const burst = (deltaY, count) =>
    canvas.evaluate((el, { deltaY, count }) => {
      const r = el.getBoundingClientRect();
      const point = { clientX: r.left + r.width * 0.6, clientY: r.top + r.height * 0.55 };
      for (let i = 0; i < count; i++)
        el.dispatchEvent(new WheelEvent('wheel', { ...point, deltaY, cancelable: true }));
    }, { deltaY, count });
  await expectFullTree(p);
  const initial = await zoom.innerText();
  await zoom.click();
  await expectScale(100);
  await wheelAt(canvas, -100);
  await expectScale(110);
  await wheelAt(canvas, 100);
  await expectScale(100);
  await burst(-100, 5);
  await expectScale(150);
  const atPointer = () => canvas.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const tree = el.querySelector('.tree').getBoundingClientRect();
    return [(box.left + box.width * 0.6 - tree.left) / tree.width, (box.top + box.height * 0.55 - tree.top) / tree.height];
  });
  const before = await atPointer();
  await wheelAt(canvas, -100);
  await expectScale(160);
  const after = await atPointer();
  assert.ok(after.every((v, i) => Math.abs(v - before[i]) < 0.003), 'Wheel zoom lost the pointer position');
  const offset = () => canvas.evaluate((el) => [el.scrollLeft, el.scrollTop]);
  const position = await offset();
  assert.ok(position.some((v) => v > 0));
  const switchPage = async () => {
    await p.locator('.sidebar').getByTitle('任务', { exact: true }).click();
    await canvas.waitFor({ state: 'detached' });
    await p.locator('.sidebar').getByTitle('组织架构', { exact: true }).click();
    await canvas.waitFor();
  };
  await switchPage();
  await expectScale(160);
  assert.deepEqual(await offset(), position);
  await p.getByRole('button', { name: '成员列表', exact: true }).click();
  await p.getByRole('button', { name: '架构图', exact: true }).click();
  await expectScale(160);
  assert.deepEqual(await offset(), position);
  await p.getByLabel('查看部门').selectOption({ label: '美术部' });
  await expectFullTree(p);
  await zoom.click();
  await switchPage();
  await expectScale(100);
  assert.equal(await p.locator('.dept').count(), 1);
  await p.getByTitle('显示完整架构图').click();
  await expectFullTree(p);
  await p.getByLabel('查看部门').selectOption('');
  await expectScale(160);
  assert.deepEqual(await offset(), position);
  await burst(-100, 4);
  await expectScale(170);
  await burst(100, 20);
  await expectScale(35);
  await zoom.click();
  await expectScale(100);
  await p.getByTitle('显示完整架构图').click();
  await expectFullTree(p);
  await expectScale(parseInt(initial, 10));
  const fit = parseInt(await zoom.innerText(), 10);
  await wheelAt(canvas, -100);
  await expectScale(fit + 10);
  await zoom.click();
  await expectScale(100);
  const side = p.locator('.detailscroll');
  if (await side.count()) {
    await side.evaluate((el) => el.scrollTo(0, 0));
    await wheelAt(side, 100);
    await p.waitForFunction(() => document.querySelector('.detailscroll').scrollTop > 0);
    assert.equal(await zoom.innerText(), '100%');
  }
  await p.getByTitle('显示完整架构图').click();
  await switchPage();
  await expectFullTree(p);
  await expectScale(fit);
}

async function verifyCardHover(card, target = card) {
  const read = () =>
    card.evaluate(async (el) => {
      await Promise.allSettled(el.getAnimations().map((a) => a.finished));
      const { backgroundColor, backgroundImage, border, boxShadow, outline } = getComputedStyle(el);
      return { backgroundColor, surface: { backgroundImage, border, boxShadow, outline } };
    });
  const before = await read();
  await target.hover();
  const after = await read();
  assert.deepEqual(after.surface, before.surface, 'Hover must preserve borders, shadows and selection gradients');
  assert.notEqual(after.backgroundColor, before.backgroundColor, 'Hover must tint the card');
}

async function pressRole(p, target) {
  await target.hover();
  const read = () => target.evaluate(async (button) => {
    const card = button.closest('.boss') || button;
    const transitions = card.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition);
    await Promise.allSettled(transitions.map((a) => a.finished));
    const { backgroundColor, backgroundImage, border, boxShadow } = getComputedStyle(card);
    const parts = [button, ...button.querySelectorAll('.avatar, .persontext, .status, .current-work, .progress')];
    return { backgroundColor, backgroundImage, border, boxShadow, bounds: parts.map((el) => el.getBoundingClientRect().toJSON()) };
  });
  const { backgroundColor: hover, ...before } = await read();
  await p.mouse.down();
  try {
    const { backgroundColor: pressed, ...during } = await read();
    assert.deepEqual(during, before, 'Pressing a role must preserve its layout, edges and gradient');
    assert.notEqual(pressed, hover, 'Pressing a role should tint its background');
  } finally {
    await p.mouse.up();
  }
}

// Compare rendered edges in CSS pixels. Functional clicks alone missed a 39 px select next to a 31 px button.
async function verifyViews(app, p) {
  const changePage = async (name) => p.locator('.sidebar').getByTitle(name, { exact: true }).click();
  const resize = async (width, height) => {
    await app.evaluate(
      ({ BrowserWindow }, dims) => BrowserWindow.getAllWindows()[0].setSize(...dims),
      [width, height],
    );
    await p.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
  };
  async function row(selector, expected) {
    const controls = p.locator(selector);
    await controls.first().waitFor();
    await p.evaluate(async () => {
      await document.fonts.ready;
      const anim = document.querySelector('.page-scroll')?.getAnimations() || [];
      await Promise.allSettled(anim.map((a) => a.finished));
    });
    const boxes = await controls.evaluateAll((nodes) =>
      nodes.map((node) => {
        const { top, bottom, width, height } = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return {
          top,
          bottom,
          width,
          height,
          rightInset: parseFloat(style.paddingRight),
          select: node.matches('select'),
        };
      }),
    );
    assert.equal(boxes.length, expected, selector);
    for (const box of boxes) {
      assert.equal(box.height, 36, selector);
      assert.ok(Math.abs(box.top - boxes[0].top) < 0.5 && Math.abs(box.bottom - boxes[0].bottom) < 0.5, selector);
      if (box.select) assert.ok(box.rightInset >= 12, 'Missing dropdown arrow space: ' + selector);
    }
    return boxes;
  }
  async function controls(w) {
    const preview = '.preview-controls select, .preview-controls .btn';
    for (const next of ['浅色', '深色']) {
      await changePage('任务');
      await p.locator('.task').first().waitFor();
      await verifyViewer(p);
      await changePage('接入 Codex');
      await p.locator('.live-summary').waitFor();
      await p.locator('.setup-panel').getByText('正在检查…').waitFor({ state: 'hidden', timeout: 15000 });
      if (next === '浅色') await verifySetupPrompt(app, p);
      assert.ok(!fs.existsSync(path.join(codexHome, 'config.toml')));
      const bounds = await row(preview, 2);
      const inset = await p.locator('.pagehead').evaluate((el) => {
        const line = getComputedStyle(el, '::after');
        const title = el.querySelector('h1').getBoundingClientRect();
        return {
          left: parseFloat(line.left),
          right: parseFloat(line.right),
          title: title.left - el.getBoundingClientRect().left,
        };
      });
      assert.ok(
        inset.left > 0 && inset.left === inset.right && inset.left === inset.title,
        'The divider should respect both title margins',
      );
      const select = p.getByLabel('选择查看范围');
      await select.click();
      await p.keyboard.press('ArrowDown');
      await p.keyboard.press('Enter');
      assert.ok(await select.inputValue(), 'Keyboard selection should change the preview scope');
      await p.locator('.preview-controls').getByRole('button', { name: '刷新', exact: true }).click();
      await p.locator('.preview-controls').getByText('已刷新').waitFor();
      assert.deepEqual(await row(preview, 2), bounds, 'Refreshing must not resize the controls');
      await select.selectOption('');
      const toggle = p.getByRole('switch', { name: '深色模式' });
      if (w === 1510) await toggle.click();
      else await toggle.press(next === '浅色' ? 'Space' : 'Enter');
      await verifyTheme(p, next === '浅色' ? 'light' : 'dark');
    }
    // Stress the rendered select without writing a name to the project database.
    const fits = await p.getByLabel('选择查看范围').evaluate((el) => {
      const opt = new Option('长部门名称 · 技术负责人'.repeat(10), 'long');
      el.add(opt);
      el.selectedIndex = el.options.length - 1;
      const label = el.querySelector('selectedcontent');
      const ok =
        label &&
        label.scrollWidth > label.clientWidth &&
        getComputedStyle(label).textOverflow === 'ellipsis' &&
        label.getBoundingClientRect().right <= el.getBoundingClientRect().right - 24;
      el.selectedIndex = 0;
      opt.remove();
      return ok;
    });
    assert.ok(fits, 'Long labels must leave the arrow visible');
    await changePage('汇报收件箱');
    await row('.toolbar select', 1);
    await changePage('任务');
    await row('.toolbar select, .toolbar .search, .toolbar .mode-switch', 4);
    if (process.env.AGENTOFFICE_SCREENSHOTS && w === 1510) {
      await p.locator('.toast').waitFor({state: 'hidden'});
      await p.screenshot({ path: path.join(root, 'work', 'board.png') });
    }
    await changePage('验收中心');
    await row('.toolbar .tabs button:first-child, .toolbar .search, .toolbar select', 3);
    await changePage('组织架构');
    await row('.map-tools .mode-switch, .map-tools select', 2);
  }
  async function org(w) {
    const owner = p.locator('.root-employee');
    const checkOwner = async (pressed) => {
      assert.equal(await owner.getAttribute('aria-pressed'), String(pressed));
      const style = await owner.evaluate((el) => {
        const { borderStyle, outlineStyle, backgroundImage } = getComputedStyle(el);
        return { borderStyle, outlineStyle, backgroundImage };
      });
      assert.equal(style.borderStyle, 'none', 'Project lead card has a border');
      assert.equal(style.outlineStyle, 'none', 'Mouse interaction added an outline');
      assert.match(style.backgroundImage, /linear-gradient/);
    };
    await owner.click();
    const project = p.locator('.team-progress');
    await project.getByText('项目进度', { exact: true }).waitFor();
    assert.equal(await project.getByRole('progressbar').getAttribute('aria-valuenow'), '33');
    assert.match(await p.locator('.project-pulse').innerText(), /4 \/ 12/);
    assert.equal(await project.locator('.boxlink').count(), 3);
    if (process.env.AGENTOFFICE_SCREENSHOTS) {
      await p.locator('.toast').waitFor({state: 'hidden'});
      await p.screenshot({ path: path.join(root, 'work', 'org-' + w + '.png') });
    }
    await project.getByText('查看全部 8 项').click();
    assert.equal(await project.locator('.boxlink').count(), 8);
    assert.ok(await p.locator('.pagehead').evaluate((el) => el.scrollWidth <= el.clientWidth));
    const department = p.locator('.dept').nth(1);
    const boss = department.locator('.boss');
    const worker = department.locator('.twig .member').first();
    await boss.locator('.member').click();
    await project.getByText('部门进度', { exact: true }).waitFor();
    for (const mode of ['light', 'dark']) {
      await p.getByRole('switch', { name: '深色模式' }).click();
      await verifyTheme(p, mode);
      await checkOwner(false);
      await verifyCardHover(owner);
      await checkOwner(false);
      await pressRole(p, owner);
      await project.getByText('项目进度', { exact: true }).waitFor();
      await checkOwner(true);
      await p.locator('.pagehead h1').hover();
      await checkOwner(true);
      if (process.env.AGENTOFFICE_SCREENSHOTS)
        await p.screenshot({
          path: path.join(root, 'work', 'owner-' + mode + '-' + w + '.png'),
          animations: 'disabled',
        });
      await verifyCardHover(boss, boss.locator('.member'));
      await pressRole(p, boss.locator('.member'));
      await project.getByText('部门进度', { exact: true }).waitFor();
      const colors = await boss.evaluate(async (card) => {
        const transitions = card.getAnimations({ subtree: true }).filter((a) => a instanceof CSSTransition);
        await Promise.allSettled(transitions.map((a) => a.finished));
        const bg = (el) => getComputedStyle(el).backgroundImage;
        const surface = bg(card);
        const neighbor = document.querySelector('.boss:not(:has(.selected))');
        const selected = getComputedStyle(card);
        const normal = getComputedStyle(neighbor);
        const transparent = (selector) => {
          const style = getComputedStyle(card.querySelector(selector));
          return style.backgroundImage === 'none' && style.backgroundColor === 'rgba(0, 0, 0, 0)';
        };
        return {
          unified: transparent('.dept-top') && transparent('.member'),
          gradient: surface.includes('linear-gradient') && surface === bg(document.querySelector('.root-employee')),
          distinct: surface !== bg(neighbor),
          sameEdge: selected.border === normal.border && selected.boxShadow === normal.boxShadow,
          matching: bg(card.querySelector('.progress span')) === bg(document.querySelector('.team-progress .steps i')),
        };
      });
      assert.deepEqual(colors, { unified: true, gradient: true, distinct: true, sameEdge: true, matching: true });
      await verifyCardHover(worker);
      assert.equal(await boss.locator('.member').getAttribute('aria-pressed'), 'true');
      if (process.env.AGENTOFFICE_SCREENSHOTS)
        await p.screenshot({
          path: path.join(root, 'work', 'lead-' + mode + '-' + w + '.png'),
          animations: 'disabled',
        });
      await verifyCardHover(boss, boss.locator('.member'));
      await p.locator('.pagehead h1').hover();
      if (!only) await verifyAccent(app, p, mode, w);
      await pressRole(p, worker);
      assert.equal(await worker.getAttribute('aria-pressed'), 'true');
    }
    await p.getByRole('button', { name: '成员列表', exact: true }).click();
    await pressRole(p, p.locator('button.listrow').first());
    await p.getByRole('button', { name: '架构图', exact: true }).click();
    await p.getByTitle('返回项目概览').click();
  }
  const original = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
  for (const [w, h] of [[1510, 948], [1024, 680]]) {
    await resize(w, h);
    await p.locator('.root-employee').waitFor();
    if (!only || only === 'controls') await controls(w);
    if (!only || only === 'org') await org(w);
    if (!only || only === 'zoom') await verifyWheelZoom(p);
    if (only === 'theme') {
      await p.locator('.boss .member').first().click();
      for (const mode of ['light', 'dark']) {
        await p.getByRole('switch', { name: '深色模式' }).click();
        await verifyTheme(p, mode);
        await verifyAccent(app, p, mode, w);
      }
      await p.getByTitle('返回项目概览').click();
    }
    if (!only || only === 'activity') {
      if (only) await p.getByRole('switch', { name: '深色模式' }).click();
      await verifyMemberActivity(app, p, p.locator('.twig .member').filter({ has: p.locator('.work-bars') }).first());
      await p.getByTitle('返回项目概览').click();
      if (only === 'activity') {
        const count = await p.locator('.tree .work-bars').count();
        await p.emulateMedia({ reducedMotion: 'no-preference' });
        await changePage('任务');
        await p.locator('.lane-working .task').first().waitFor();
        assert.equal(await p.locator('.task .work-sheen').count(), count);
        assert.equal(await p.locator('.lane:not(.lane-working) .work-sheen').count(), 0);
        await verifySweepSync(p);
        await verifySweep(p.locator('.lane-working .task').first(), 'board');
        await p.getByRole('button', { name: '列表', exact: true }).click();
        assert.equal(await p.locator('.packrow .work-sheen').count(), count);
        await verifySweepSync(p);
        await p.getByRole('button', { name: '看板', exact: true }).click();
        await changePage('组织架构');
        await p.emulateMedia({ reducedMotion: null });
      }
    }
    console.log('Verified', only || 'desktop views', w, h);
  }
  if (!only) await resize(...original);
}
(async () => {
  const exe = executable
    ? path.resolve(executable)
    : path.join(root, 'node_modules/electron/dist/electron.exe');
  const launch = () =>
    electron.launch({
      executablePath: exe,
      args: executable ? [] : [root],
      env: { ...process.env, CODEX_HOME: codexHome, AGENTOFFICE_DB: db },
      timeout: 20000,
    });
  let staged, leadId, reviewSession, ownerSession;
  if (['tabs', 'cover', 'notifications'].includes(only)) tabFixture();
  if (only === 'sessions') staged = sessionFixture();
  if (only === 'waits') staged = waitFixture();
  if (only === 'scope') {
    const s = new Store(db);
    const { invoke } = require('../bridge/tools.cjs');
    try {
      const projectId = s.call('createProject', { name: '范围确认' }).id;
      const dept = s.call('createDepartment', { projectId, name: '研发组' });
      const worker = s.call('createMember', { departmentId: dept.id, name: '小雨', role: '工程师' });
      const task = invoke(s, 'createPack', {
        projectId, actorId: dept.leadId, assigneeId: worker.id, title: '桥梁光照修复',
        description: '修正经过桥柱时的亮度跳变。', criteria: '验证桥柱和桥面亮度平稳。',
        writeScope: '仅桥梁光照源码', readOnlyScope: '正式页、预览和取景证据',
      });
      const pause = invoke(s, 'blockPack', {
        packId: task.id, actorId: worker.id, needsClarification: true, reason: '是否允许修改既有光照测试？',
      });
      staged = { actorId: dept.leadId, packId: task.id, expectedUpdatedAt: pause.updatedAt };
    } finally { s.close(); }
  }
  const firstLines = '质量组和架构组已就位。原有三个组继续开发。';
  const originalReport = firstLines + '已核对所有会话绑定，两组均为 staffed，未绑定 0。详细检查记录已附在各自的任务中。';
  if (only === 'sync') {
    const s = new Store(db, { capacity: () => ({ maxHeavy: 2 }) });
    try {
      ownerSession = mockSession('task_complete', 'high');
      const project = s.call('createProject', { name: '验收同步', sessionId: ownerSession.id });
      const projectId = project.id;
      leadId = project.leadId;
      s.call('report', { fromId: leadId, text: originalReport });
      const dev = s.call('createDepartment', { projectId, name: '研发组', leadName: '阿宁' });
      const qa = s.call('createDepartment', { projectId, name: '质量组' });
      const worker = s.call('createMember', { departmentId: dev.id, name: '小雨', role: '工程师' });
      reviewSession = mockSession('task_complete', 'high');
      const memberId = s.call('createMember', {
        departmentId: qa.id, name: '青栀', role: '桌面与存档审查', sessionId: reviewSession.id,
      }).id;
      s.call('updateMember', { memberId, status: 'sleeping' });
      const packId = s.call('createPack', {
        projectId, title: '存档恢复与异常流程', assigneeId: worker.id, reviewerId: memberId,
      }).id;
      s.call('startPack', { packId, actorId: worker.id });
      s.call('submitPack', { packId, actorId: worker.id, output: '恢复流程自检通过' });
      staged = { actorId: memberId, memberId, packId, expectedRevision: 1, activity: 'review' };
    } finally { s.close(); }
  }
  if (only === 'phases') {
    const s = new Store(db, { capacity: () => ({ maxHeavy: 2 }) });
    try {
      const projectId = s.call('createProject', { name: '分阶段协作' }).id;
      const dept = s.call('createDepartment', { projectId, name: '研发组' });
      const worker = s.call('createMember', { departmentId: dept.id, name: '小雨', role: '工程师' });
      const w = s.call('createPack', {
        projectId, title: '存档恢复与异常流程', assigneeId: worker.id, actorId: dept.leadId,
        phases: ['analysis', 'development', 'build', 'verify', 'report'],
      });
      staged = { packId: w.id, actorId: worker.id };
      const start = s.call('startPack', staged);
      const dev = s.call('progressPack', { ...staged, progress: 20, nextPhase: 'development', expectedUpdatedAt: start.updatedAt });
      s.call('progressPack', {
        ...staged, progress: 54, nextPhase: 'build', expectedUpdatedAt: dev.updatedAt,
        note: '修复已完成，等待本机更新放行。', nextAction: '生成 Windows 安装包',
      });
    } finally { s.close(); }
  }
  const app = await launch();
  const errors = [];
  try {
    const p = await app.firstWindow({ timeout: 16000 });
    p.on('pageerror', (e) => errors.push(e.message));
    p.setDefaultTimeout(3500);
    const hit = async (text) => p.getByText(text, { exact: true }).first().click();
    const visit = async (name) => {
      await p.locator('.sidebar').getByTitle(name, { exact: true }).click();
      await p.getByRole('heading', { level: 1, name, exact: true }).waitFor();
      await verifyViewer(p);
    };
    if (!only || only === 'boundary') await verifyBoundary(p);
    if (only === 'boundary') {
      assert.equal(await app.evaluate(({ app }) => app.getVersion()), require('../package.json').version);
      await p.locator('.tree .member').first().waitFor();
    }
    if (only === 'notifications') {
      await verifyNotifications(app, p, visit);
    } else if (only === 'waits') {
      await verifyWaits(app, p, visit, staged);
    } else if (only === 'scope') {
      await visit('任务');
      await p.locator('.task').filter({ hasText: '桥梁光照修复' }).click();
      const dialog = p.locator('dialog[open]');
      const label = (name) => dialog.getByText(name, { exact: true });
      for (const name of ['待主管确认范围', '是否允许修改既有光照测试？', '可修改范围', '仅桥梁光照源码', '只读范围', '正式页、预览和取景证据'])
        await label(name).waitFor();
      await verifyViewer(p);
      if (process.env.AGENTOFFICE_SCREENSHOTS)
        await dialog.screenshot({ path: path.join(root, 'work', 'scope.png') });
      const s = new Store(db);
      try {
        require('../bridge/tools.cjs').invoke(s, 'updatePack', {
          ...staged, writeScope: '桥梁光照源码和既有测试', readOnlyScope: '正式页、预览和取景证据',
        });
        await label('桥梁光照源码和既有测试').waitFor({ timeout: 6500 });
        assert.equal(await label('待主管确认范围').count(), 0);
        assert.equal(await dialog.locator('.status').first().innerText(), '待开始');
        await verifyViewer(p);
      } finally { s.close(); }
    } else if (only === 'cover') {
      await verifyCovers(p, visit);
    } else if (only === 'tabs') {
      await verifyProjectTabs(app, p, visit);
    } else if (only === 'sessions') {
      await verifySessions(p, staged);
    } else if (only === 'sync') {
      const card = p.locator('.twig .member').filter({ has: p.getByText('青栀', { exact: true }) });
      const detail = p.getByTestId('member-activity');
      const wait = { timeout: 6500 };
      await card.locator('.s-waiting').waitFor(wait);
      await p.locator('.root-employee .s-waiting').waitFor(wait);
      assert.equal(await card.locator('.work-sheen').count(), 0);
      const report = p.locator('.inspector .panel-note').filter({ hasText: firstLines });
      assert.equal(await report.locator('p').textContent(), firstLines);
      await report.getByRole('button', { name: '展开全文' }).click();
      assert.equal(await report.locator('p').textContent(), originalReport);
      await report.getByRole('button', { name: '收起' }).click();
      assert.equal(await report.locator('p').textContent(), firstLines);
      await card.click();
      await p.getByText('待此成员验收').waitFor();
      await p.locator('.inspector').getByText('推理强度', { exact: true }).waitFor();
      await p.locator('.inspector dd').getByText('high', { exact: true }).waitFor();
      const s = new Store(db, { capacity: () => ({ maxHeavy: 2 }) });
      const { invoke } = require('../bridge/tools.cjs');
      try {
        const { actorId, memberId, packId, expectedRevision } = staged;
        const { activity } = invoke(s, 'updateMember', staged);
        await detail.getByText('已登记的工作').waitFor(wait);
        await card.locator('.status.s-waiting').waitFor();
        assert.equal(await card.locator('.work-sheen').count(), 0);
        reviewSession.append('task_started');
        await card.locator('.s-working .work-bars').waitFor(wait);
        await card.getByText('验收中').waitFor();
        assert.equal(await card.locator('.work-sheen').count(), 1);
        assert.equal(await p.locator('.tree .work-sheen').count(), 1);
        await detail.getByText('存档恢复与异常流程').first().waitFor();
        const note = '正在检查旧版存档';
        // Shorten the lease in the same commit as progress so the viewer
        // schedules expiry from a real workflow event, without another write.
        s.db.exec(`CREATE TEMP TRIGGER shortExpiry AFTER UPDATE OF note ON memberActivities
          BEGIN UPDATE memberActivities SET expiresAt=strftime('%Y-%m-%dT%H:%M:%fZ','now','+4 seconds')
          WHERE id=NEW.id; END;
          CREATE TEMP TRIGGER shortWait AFTER INSERT ON events
          WHEN json_extract(NEW.waitInfo,'$.kind')='reviewing'
          BEGIN UPDATE events SET waitInfo=json_set(NEW.waitInfo,'$.expiresAt',
            (SELECT expiresAt FROM memberActivities WHERE memberId=NEW.memberId)) WHERE id=NEW.id; END`);
        invoke(s, 'updateMember', { actorId, memberId, activity: 'progress', activityId: activity.id, note });
        await detail.getByText(note).waitFor(wait);
        assert.equal(await p.getByText('还没有分配任务').count(), 0);
        await verifyViewer(p);
        if (process.env.AGENTOFFICE_SCREENSHOTS)
          await p.screenshot({ path: path.join(root, 'work', 'sync.png') });
        reviewSession.append('task_complete');
        await card.locator('.status.s-waiting').waitFor(wait);
        await detail.waitFor({ state: 'hidden', ...wait });
        assert.equal(await p.locator('.work-sheen').count(), 0);
        await p.getByText('待此成员验收').waitFor();
        // A running reviewer may not have started this particular review yet.
        ownerSession.append('task_started');
        reviewSession.append('task_started');
        await card.locator('.work-bars').waitFor(wait);
        const reviewLabel = p.locator('.inspector .boxlink .status.s-review');
        assert.equal(await reviewLabel.innerText(), '待验收');
        await p.locator('.wait-shortcut').waitFor();
        invoke(s, 'updateMember', staged);
        await detail.locator('.boxlink').getByText('验收中', { exact: true }).waitFor(wait);
        assert.equal(await reviewLabel.innerText(), '验收中');
        await p.locator('.member .wait-line').getByText('等青栀的验收结论').waitFor();
        await p.locator('.root-employee .s-working').waitFor(wait);
        assert.equal(await p.locator('.tree .status.s-waiting').count(), 2);
        assert.equal(await p.getByText('待此成员验收').count(), 0);
        await hit('阻塞关系');
        await p.locator('.waiting-members').getByText('等待中的成员（2）').waitFor(wait);
        assert.deepEqual(await p.locator('.waiting-members b').allTextContents(), ['阿宁', '小雨']);
        await verifyWaitCoverage(p);
        await p.locator('.waiting-members').getByText('等小雨交付').click();
        assert.equal(await p.locator('.wait-head span').first().innerText(), '等待关系（2） · 每人一项');
        assert.equal(await p.locator('.wait-path').count(), 2);
        await p.locator('.wait-inspector').getByText('等青栀的验收结论').waitFor();
        await p.locator('.wait-inspector .wait-follow').click();
        await p.locator('.wait-dest[data-state="result"]').getByText('验收中').waitFor();
        await p.locator('.wait-inspector').getByText('排队用时').waitFor();
        await p.locator('.wait-inspector').getByText('验收用时').waitFor();
        if (process.env.AGENTOFFICE_SCREENSHOTS) {
          await p.mouse.move(5, 5);
          await p.screenshot({ path: path.join(root, 'work', 'sync-wait.png'), animations: 'disabled' });
        }
        await hit('成员列表');
        await p.locator('.listrow.hd').getByText('推理强度', { exact: true }).waitFor();
        await p.locator('.listrow').filter({ hasText: '青栀' }).getByText('high', { exact: true }).waitFor();
        await p.locator('.listrow').filter({ hasText: '青栀' }).getByText('验收中').waitFor();
        await hit('架构图');
        await p.getByTitle('返回项目概览').click();
        await p.getByText('正在检查第 1 版').waitFor();
        ownerSession.append('task_complete');
        invoke(s, 'reviewPack', { actorId, packId, expectedRevision, accept: true });
        await p.locator('.root-employee .s-sleeping').waitFor(wait);
        await card.getByText('工作中', { exact: true }).waitFor(wait);
        reviewSession.append('task_complete');
        await card.locator('.s-sleeping').waitFor(wait);
        assert.equal(await p.locator('.tree .member .s-sleeping').count(), 4);
        assert.equal(await p.locator('.tree .member .s-idle').count(), 1);
        const sleep = await card.evaluate((el) => ({
          label: getComputedStyle(el.querySelector('.s-sleeping')).color,
          icon: getComputedStyle(el.querySelector('.s-sleeping svg')).color,
          dot: getComputedStyle(el.querySelector('.dot')).backgroundColor,
        }));
        assert.equal(sleep.label, sleep.icon);
        assert.equal(sleep.label, sleep.dot);
        const [red, green, blue] = sleep.label.match(/\d+/g).map(Number);
        assert.ok(blue > red && red > green, 'Sleeping should be purple');
        await card.click();
        await p.locator('.inspector .s-sleeping').waitFor();
        await detail.waitFor({ state: 'hidden' });
        assert.equal(await p.getByText('待此成员验收').count(), 0);
        await visit('汇报收件箱');
        assert.equal(await p.locator('.report-text p').textContent(), originalReport);
        s.call('report', { fromId: leadId, text: originalReport, level: 'urgent' });
        await visit('组织架构');
        await p.locator('.inspector .panel-note').getByText(originalReport, { exact: true }).waitFor(wait);
      } finally { s.close(); }
    } else if (only === 'phases') {
      await p.locator('.member').filter({ hasText: '小雨' }).getByText(/待继续.*54%/).waitFor();
      await visit('任务');
      await p.locator('.task').getByText('待继续 · 构建').waitFor();
      await p.locator('.task').click();
      const detail = p.getByTestId('task-phases');
      await detail.locator('[aria-current=step]').filter({ hasText: '构建' }).waitFor();
      assert.equal(await p.locator('dialog[open] .status').first().innerText(), '待继续');
      assert.equal(await p.locator('dialog[open]').getByText('待开始', { exact: true }).count(), 0);
      await verifyViewer(p);
      if (process.env.AGENTOFFICE_SCREENSHOTS)
        await p.locator('dialog[open]').screenshot({ path: path.join(root, 'work', 'phases.png') });
      const s = new Store(db, { capacity: () => ({ maxHeavy: 2 }) });
      try {
        await p.keyboard.press('Escape');
        await visit('组织架构');
        s.call('startPack', staged);
        const card = p.locator('.inspector .boxlink');
        const resumed = '开发已完成，构建已开始。';
        await card.getByText(resumed, { exact: true }).waitFor({ timeout: 6000 });
        assert.equal(await card.getByTitle(resumed).innerText(), resumed);
        assert.match(await card.innerText(), /任务更新/);
        await card.getByText('下一步', { exact: true }).waitFor();
        await card.getByText('生成 Windows 安装包', { exact: true }).waitFor();
        assert.doesNotMatch(await card.innerText(), /下一阶段|等待本机更新放行/);
        await card.click();
        await p.locator('dialog[open]').getByText('工作记录', { exact: true }).click();
        await p.locator('dialog[open] details').getByText('修复已完成，等待本机更新放行。').waitFor();
        await p.locator('dialog[open] details').getByText('下一步 · 生成 Windows 安装包').waitFor();
        await p.keyboard.press('Escape');
        const fresh = '已核对安装包版本。';
        s.call('progressPack', { ...staged, progress: 54, note: fresh });
        await card.getByText(fresh, { exact: true }).waitFor({ timeout: 6000 });
        assert.match(await card.innerText(), /进度更新/);
        assert.doesNotMatch(await card.innerText(), /下一步|生成 Windows 安装包/);
        await card.getByText('下一阶段', { exact: true }).waitFor();
        await card.getByText('高负载验证', { exact: true }).waitFor();
        const nextAction = '检查断网时能否正常启动';
        const long = fresh + '安装包内的配置文件、资源清单和版本号均与发布记录相符。';
        const current = s.call('progressPack', { ...staged, progress: 54, note: long, nextAction });
        await card.getByText(nextAction, { exact: true }).waitFor({ timeout: 6000 });
        assert.equal(await card.getByTitle(long).innerText(), fresh);
        assert.doesNotMatch(await card.innerText(), /下一阶段/);
        if (process.env.AGENTOFFICE_SCREENSHOTS)
          await card.screenshot({ path: path.join(root, 'work', 'next-action.png') });
        await visit('任务');
        await p.locator('.task').click();
        const summary = '安装包已生成。正在验证离线启动。';
        const note = summary + '已逐项核对安装文件和缓存。';
        s.call('progressPack', { ...staged, progress: 75, nextPhase: 'verify', expectedUpdatedAt: current.updatedAt, note });
        await detail.locator('[aria-current=step]').filter({ hasText: '高负载验证' }).waitFor({ timeout: 6000 });
        await p.keyboard.press('Escape');
        await hit('列表');
        await p.locator('button.packrow').getByText('高负载验证').waitFor();
        await visit('组织架构');
        const brief = card.getByText(summary, { exact: true });
        await brief.waitFor();
        const full = '构建完成，已进入高负载验证 · ' + note;
        assert.equal(await brief.getAttribute('title'), full);
        assert.doesNotMatch(await card.innerText(), /检查断网/);
        if (process.env.AGENTOFFICE_SCREENSHOTS)
          await card.screenshot({ path: path.join(root, 'work', 'brief.png') });
        await card.click();
        await p.locator('dialog[open]').getByText('工作记录', { exact: true }).click();
        await p.locator('dialog[open] details').getByText(full).waitFor();
        await p.keyboard.press('Escape');
        const single = '已核对离线启动时的各项配置和资源文件，接下来继续测试启动时遇到网络中断的情况';
        s.call('progressPack', { ...staged, progress: 80, note: single });
        await card.getByTitle(single).waitFor({ timeout: 6000 });
        assert.equal(await card.getByTitle(single).innerText(), '已核对离线启动时的各项配置和资源文件…');
        const short = '离线启动正常。';
        const verified = s.call('progressPack', { ...staged, progress: 90, note: short + '下一步：复核恢复流程' });
        await card.getByText(short, { exact: true }).waitFor({ timeout: 6000 });
        await card.getByText('复核恢复流程', { exact: true }).waitFor();
        const legacy = '已完成安装文件及各项配置的逐项核对并检查网络中断时的启动流程与恢复方式';
        s.call('progressPack', {
          ...staged, progress: 95, note: legacy, nextPhase: 'report', expectedUpdatedAt: verified.updatedAt,
        });
        const stage = '高负载验证完成，已进入整理结果';
        const fallback = card.getByText(stage, { exact: true });
        await fallback.waitFor({ timeout: 6000 });
        assert.equal(await fallback.getAttribute('title'), stage + ' · ' + legacy);
        assert.doesNotMatch(await card.innerText(), /下一步|下一阶段|复核恢复流程/);
      } finally { s.close(); }
    } else if (only === 'resources') {
      await visit('项目信息');
      const row = p.getByTestId('worker-capacity');
      await row.getByText(/当前上限\s*\d+/).waitFor();
      await p.getByText(/观察间隔当前为 (3|6|12) 秒/).waitFor();
      await verifyViewer(p);
      if (process.env.AGENTOFFICE_SCREENSHOTS)
        await p.locator('.resources').screenshot({ path: path.join(root, 'work', 'resources.png') });
    } else if (only !== 'boundary') await verifyViews(app, p);
    if (only) {
      assert.deepEqual(errors, []);
      console.log('Passed desktop scope:', only);
      return;
    }
    await p.getByRole('switch', { name: '深色模式' }).click();
    await verifyTheme(p, 'light');
    await p.keyboard.press('Control+k');
    const finder = p.getByRole('dialog').getByRole('combobox');
    await finder.fill('工作包');
    await p.getByRole('option').getByText('任务', { exact: true }).waitFor();
    await finder.fill('角色设计师');
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('Enter');
    await p.getByText('成员详情', { exact: true }).waitFor();
    await verifyViewer(p);
    await p.getByTitle('返回项目概览').click();
    await p.getByLabel('查看部门').selectOption({ label: '美术部' });
    await p.locator('.dept').first().waitFor();
    assert.equal(await p.locator('.dept').count(), 1);
    await p.getByLabel('查看部门').selectOption('');
    await hit('任务');
    await p.locator('.task').first().waitFor();
    await p.getByLabel('按任务状态筛选').selectOption('review');
    assert.equal(await p.locator('.task').count(), 2);
    await hit('列表');
    await p.locator('button.packrow').first().waitFor();
    assert.equal(await p.locator('button.packrow').count(), 2);
    await hit('看板');
    console.log('Themes, keyboard search, department filter and work board ready');
    await p.locator('.task').first().click();
    await p.locator('dialog[open] .modal-body').waitFor();
    await verifyViewer(p);
    await p.keyboard.press('Escape');
    await visit('项目列表');
    assert.ok(!fs.existsSync(db), 'Viewer must not create a project DB');
    const s = new Store(db);
    try {
      const pr = s.call('createProject', { name: '本机验收测试', leadName: '负责人甲' });
      const projectId = pr.id;
      const dept = s.call('createDepartment', { projectId, name: '制作部门', leadName: '主管乙' });
      const member = s.call('createMember', { departmentId: dept.id, name: '成员丙', role: '动作师' });
      const task = s.call('createPack', { projectId, title: '整套动作', assigneeId: member.id });
      const packId = task.id;
      const note = s.call('saveContext', { projectId, title: '开发规范', content: '首版规范' });
      s.call('report', { fromId: pr.leadId, text: '第一份汇报' });
      await p.getByRole('tab', { name: '本机验收测试' }).waitFor({ timeout: 6000 });
      await p.locator('.project-tile').getByText('本机验收测试').click({ timeout: 6000 });
      await p.getByText('成员丙', { exact: true }).first().waitFor();
      await verifyBoundary(p);
      await p.getByText('成员丙', { exact: true }).first().click();
      await p.getByText('成员详情', { exact: true }).waitFor();
      await verifyViewer(p);
      await p.locator('.boxlink').filter({ hasText: '整套动作' }).click();
      const dialog = p.locator('dialog[open]');
      await dialog.getByText('尚未提交').waitFor();
      await verifyViewer(p);
      s.call('startPack', { packId });
      s.call('progressPack', { packId, progress: 68, note: '进度自动刷新' });
      await dialog.getByText('68%', { exact: true }).waitFor();
      await verifyViewer(p);
      await p.keyboard.press('Escape');
      await p.locator('.root-employee').click();
      const progress = p.locator('.team-progress');
      await progress.getByText('进度自动刷新').waitFor();
      assert.doesNotMatch(await p.locator('.inspector').innerText(), /还没有分配任务/);
      await p.locator('.boss .member').click();
      await progress.getByText('部门进度', { exact: true }).waitFor();
      await progress.getByText('68%', { exact: true }).waitFor();
      s.call('blockPack', { packId, reason: '等待补充素材' });
      await progress.getByText('等待补充素材').waitFor();
      await p.locator('.twig .current-work.s-blocked').getByText(/68%/).waitFor();
      assert.match(await p.locator('.project-pulse').innerText(), /受阻 1/);
      s.call('startPack', { packId });
      await progress.getByText('进度自动刷新').waitFor();
      await progress.locator('.boxlink').click();
      await dialog.getByText('68%', { exact: true }).waitFor();
      s.call('submitPack', { packId, output: '已交付完整动作' });
      await dialog.getByText('已交付完整动作', { exact: true }).waitFor();
      await verifyViewer(p);
      await dialog.getByLabel('关闭对话框').click();
      await visit('验收中心');
      await p.getByText('整套动作', { exact: true }).first().click();
      await dialog.getByText('已交付完整动作', { exact: true }).waitFor();
      await verifyViewer(p);
      await p.keyboard.press('Escape');
      await visit('共享上下文');
      const reader = p.locator('.context-reader');
      await reader.getByText('首版规范').waitFor();
      s.call('saveContext', { projectId, contextId: note.id, expectedVersion: note.version, content: '外部更新' });
      await reader.getByText('外部更新').waitFor();
      await p.getByLabel('查看版本').selectOption('1');
      await reader.getByText('首版规范').waitFor();
      await verifyViewer(p);
      await hit('返回当前版本');
      await reader.getByText('外部更新').waitFor();
      await p.getByLabel('搜索共享上下文').fill('无结果');
      await p.locator('.context-empty').waitFor();
      await p.getByLabel('搜索共享上下文').fill('');
      const snapshot = () => s.call('snapshot', { projectId, includeContext: true });
      const before = snapshot();
      await visit('汇报收件箱');
      await p.getByText('第一份汇报').waitFor();
      await p.getByLabel('只看未读').check();
      await p.getByText('第一份汇报').waitFor();
      await visit('活动记录');
      await hit('高负载任务');
      await p.getByText('暂无被拒的高负载申请').waitFor();
      const load = require('../core/capacity.cjs');
      const runHeavy = s.call('createPack', {
        projectId,
        title: '批量渲染',
        assigneeId: member.id,
        workload: 'heavy',
      });
      const cpu = (cpuPct) => () =>
        load.decide({
          cpuPct,
          threads: 12,
          totalGB: 32,
          freeGB: 18,
          cpuWindow: { sampleMs: 150, rawCpuPct: cpuPct },
        });
      s.capacity = cpu(92);
      assert.throws(() => s.call('startPack', { packId: runHeavy.id }), { code: 'AO_HEAVY_LIMIT' });
      const logItem = p.locator('.heavy-entry');
      await logItem.getByText('已拒绝', { exact: true }).waitFor();
      assert.match(await logItem.innerText(), /CPU 达到 92%.*84%/);
      await logItem.locator('summary').click();
      await logItem.getByText(/采样时长 150 毫秒/).waitFor();
      await p.getByLabel('按任务筛选启动记录').selectOption(packId);
      await p.getByText('暂无被拒的高负载申请').waitFor();
      await p.getByLabel('按任务筛选启动记录').selectOption(runHeavy.id);
      await logItem.locator('summary').click();
      s.capacity = cpu(10);
      s.call('startPack', { packId: runHeavy.id });
      await logItem.locator('.heavy-next').waitFor();
      await logItem.locator('.heavy-series').waitFor({ timeout: 9500 });
      assert.equal(await logItem.locator('.heavy-series i').count(), 6);
      await verifyViewer(p);
      if (process.env.AGENTOFFICE_SCREENSHOTS) {
        await p.screenshot({ path: path.join(root, 'work', 'heavy-light.png') });
        await p.getByRole('switch', { name: '深色模式' }).click();
        await verifyTheme(p, 'dark');
        await p.screenshot({ path: path.join(root, 'work', 'heavy-dark.png') });
        await p.getByRole('switch', { name: '深色模式' }).click();
        await verifyTheme(p, 'light');
      }
      await p.getByLabel('只看被拒').uncheck();
      await logItem.getByText('已启动', { exact: true }).waitFor();
      assert.equal(await logItem.count(), 2);
      await logItem.last().getByText('查看任务').click();
      await dialog.getByText('批量渲染', { exact: true }).waitFor();
      await p.keyboard.press('Escape');
      await hit('项目动态');
      await p.getByLabel('搜索活动').waitFor();
      const afterHeavy = snapshot();
      await visit('项目信息');
      await p.locator('.resources').waitFor();
      await verifyViewer(p);
      await visit('组织架构');
      await p.getByText('任务已开始，等待首次进度更新').waitFor();
      await hit('成员列表');
      await p.locator('.listrow').getByText(/进行中 0% · 批量渲染/).waitFor();
      s.call('createMember', { departmentId: dept.id, name: '另一会话丁', role: '动作师' });
      await p.getByText('另一会话丁', { exact: true }).waitFor();
      await verifyViewer(p);
      await visit('接入 Codex');
      await p.locator('.live-summary').waitFor();
      await p.locator('.setup-panel').getByText('正在检查…').waitFor({ state: 'hidden', timeout: 15000 });
      await verifySetupPrompt(app, p, projectId);
      await verifyBoundary(p);
      assert.ok(!fs.existsSync(path.join(codexHome, 'config.toml')));
      assert.equal(s.call('list').length, 1);
      const after = snapshot();
      for (const k of ['context', 'reports', 'departments']) assert.deepEqual(after[k], before[k]);
      assert.deepEqual(after.packs, afterHeavy.packs);
      assert.deepEqual(
        after.packs.find((p) => p.id === packId),
        before.packs[0],
      );
      assert.equal(after.members.length, 4);
      assert.equal(after.reports[0].read, false);
      await visit('组织架构');
      await p.getByRole('button', { name: '主题色', exact: true }).click();
      await p.getByLabel('十六进制颜色值').fill('#cc6480');
      await p.keyboard.press('Escape');
      console.log('Read-only IPC, live updates, history, review, reports and resource display verified');
    } finally {
      s.close();
    }
    assert.deepEqual(errors, []);
  } catch (e) {
    const p = app.windows()[0];
    console.log(errors);
    console.log((await p.locator('body').innerText()).slice(-780));
    await p.screenshot({ path: path.join(root, 'work', 'error.png') });
    throw e;
  } finally {
    await app.close();
  }
  const two = await launch();
  try {
    const p = await two.firstWindow();
    await p.getByText('另一会话丁', { exact: true }).waitFor({ timeout: 6000 });
    await verifyTheme(p, 'light');
    assert.equal(await p.evaluate(() => document.documentElement.dataset.accent), 'custom');
    assert.equal(await p.evaluate(() => document.documentElement.style.getPropertyValue('--seed')), '#cc6480');
    console.log('Restart persistence ready', db);
  } finally {
    await two.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
