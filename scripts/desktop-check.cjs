const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const { _electron: electron } = require('playwright-core');
const root = path.resolve(__dirname, '..');
const db = path.join(root, 'work', 'ui-e2e-' + Date.now(), 'office.sqlite');
// A desktop test must never read or change the developer's own servers.
const codexHome = path.join(path.dirname(db), 'codex');
fs.mkdirSync(codexHome, { recursive: true });
const { Store } = require('../core/store.cjs');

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

// Compare rendered edges in CSS pixels. Functional clicks alone missed a 39 px select next to a 31 px button.
async function verifyControlRows(app, p) {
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
  const preview = '.preview-controls select, .preview-controls .btn';
  const original = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize());
  for (const [w, h] of [
    [1510, 948],
    [1024, 680],
  ]) {
    await resize(w, h);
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
    await changePage('验收中心');
    await row('.toolbar .tabs button:first-child, .toolbar .search, .toolbar select', 3);
    await changePage('组织架构');
    await row('.map-tools .mode-switch, .map-tools select', 2);
    console.log('Dropdown alignment, keyboard selection, long labels and refresh checked at', w, h);
  }
  await resize(...original);
}
(async () => {
  const exe = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(root, 'node_modules/electron/dist/electron.exe');
  const launch = () =>
    electron.launch({
      executablePath: exe,
      args: process.argv[2] ? [] : [root],
      env: { ...process.env, CODEX_HOME: codexHome, AGENTOFFICE_DB: db },
      timeout: 20000,
    });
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
    await verifyBoundary(p);
    await verifyControlRows(app, p);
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
      await p.locator('.project-name').getByText('本机验收测试').waitFor({ timeout: 6000 });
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
      await visit('项目信息');
      await p.locator('.resources').waitFor();
      await verifyViewer(p);
      await visit('组织架构');
      await hit('成员列表');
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
      for (const k of ['context', 'reports', 'packs', 'departments']) assert.deepEqual(after[k], before[k]);
      assert.equal(after.members.length, 4);
      assert.equal(after.reports[0].read, false);
      await visit('组织架构');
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
    console.log('Restart persistence ready', db);
  } finally {
    await two.close();
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
