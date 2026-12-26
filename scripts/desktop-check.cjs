const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const { _electron: electron } = require('playwright-core');
const root = path.resolve(__dirname, '..');
const db = path.join(root, 'work', 'ui-e2e-' + Date.now(), 'office.sqlite');
// A desktop test must never read or change the developer's own servers.
const codexHome = path.join(path.dirname(db), 'codex');
fs.mkdirSync(codexHome, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// A centered flex box can still paint Chinese glyphs above the icon's center.
async function verifyHeaderInk(app, button) {
  const shot = await button.screenshot({ scale: 'css' });
  const [icon, label] = await app.evaluate(({ nativeImage }, png) => {
    const img = nativeImage.createFromBuffer(Buffer.from(png, 'base64'));
    const { width, height } = img.getSize();
    const pixels = img.toBitmap();
    const bg = (Math.floor(height / 2) * width + 6) * 4;
    function center(left, right) {
      let sum = 0,
        weight = 0;
      for (let y = 3; y < height - 3; y++) {
        for (let x = left; x < right; x++) {
          const i = (y * width + x) * 4;
          const contrast = Math.max(...[0, 1, 2].map((c) => Math.abs(pixels[i + c] - pixels[bg + c])));
          if (contrast < 60) continue;
          weight += contrast;
          sum += (y + 0.5) * contrast;
        }
      }
      return sum / weight - height / 2;
    }
    // The gap between the leading icon and the label spans the 35px mark.
    return [center(6, 35), center(35, width - 6)];
  }, shot.toString('base64'));
  assert.ok(
    Math.max(Math.abs(icon), Math.abs(label), Math.abs(icon - label)) <= 1,
    (await button.innerText()) + ' vertical offsets: ' + JSON.stringify({ icon, label }),
  );
}
async function verifyHeaderSwitch(app, p, page, labels) {
  // Read the first frame before a short color transition can finish.
  const colors = await p
    .locator('.sidebar')
    .getByTitle(page, { exact: true })
    .evaluate(async (link) => {
      link.click();
      await new Promise(requestAnimationFrame);
      const action = document.querySelector('.pagehead .actions button');
      const style = getComputedStyle(action);
      const read = () => [style.backgroundColor, style.borderTopColor, style.color];
      const first = read();
      await Promise.allSettled(action.getAnimations().map((a) => a.finished));
      return [first, read()];
    });
  assert.deepEqual(colors[0], colors[1], page + ' inherited another page’s button colors');
  const buttons = p.locator('.pagehead .actions button');
  assert.deepEqual(await buttons.allInnerTexts(), labels);
  for (const button of await buttons.all()) await verifyHeaderInk(app, button);
}

// Capture the real IPC payload without overwriting the desktop user's clipboard.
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
    const team = p.locator('.team-panel');
    await team.getByRole('button', { name: '复制组队指令' }).click();
    await p
      .locator('.toast')
      .getByText(/已复制组队指令/)
      .waitFor();
    const collaboration = await capture.evaluate((c) => c.read());
    await team.locator('summary').click();
    assert.equal(collaboration, await team.locator('.longtext').innerText());
    assert.match(
      collaboration,
      /现有及后续新增.*一线成员.*侧栏 Codex 会话.*复用已有会话.*不用子代理.*返工消息.*无需.*再次确认.*dispatch/,
    );
    assert.doesNotMatch(collaboration, /已确认的分工|浮岛物语|undefined/);
    assert.match(collaboration, /reviewPack.*原执行人.*不代修/);
    if (projectId) {
      assert.ok(collaboration.includes(projectId));
      assert.match(await team.innerText(), /已绑定 0 \/ 4 人/);
    } else assert.match(collaboration, /缺少时创建项目/);
    const query = await p.locator('.codeblock code').filter({ hasText: '不创建会话或启动任务' }).innerText();
    assert.match(query, /只读/);
    assert.ok(await team.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await team.locator('summary').click();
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
      await verifyHeaderSwitch(app, p, '组织架构', ['新建部门', '添加成员']);
      await verifyHeaderSwitch(app, p, '任务', ['新建任务']);
      await changePage('接入 Codex');
      await p.locator('.live-summary').waitFor();
      await p.locator('.setup-panel').getByText('正在检查…').waitFor({ state: 'hidden', timeout: 15000 });
      if (next === '浅色') await verifySetupPrompt(app, p);
      if (process.env.AGENTOFFICE_TEST_SETUP === '1' && w === 1510 && next === '浅色') {
        assert.equal(await app.evaluate(() => process.env.CODEX_HOME), codexHome);
        const setup = p.locator('.setup-panel');
        const file = path.join(codexHome, 'config.toml');
        assert.ok(!fs.existsSync(file));
        await setup.getByRole('button', { name: '一键接入' }).click();
        await setup.getByText('已注册', { exact: true }).waitFor({ timeout: 15000 });
        const original = fs.readFileSync(file, 'utf8');
        assert.match(original, /^cwd = /m);
        fs.writeFileSync(file, original.replace(/^cwd = .*$/m, 'tool_timeout_sec = 30'));
        await setup.getByRole('button', { name: '重新检查' }).click();
        await setup.getByRole('button', { name: '修复接入' }).click({ timeout: 15000 });
        await setup.getByText('已注册', { exact: true }).waitFor({ timeout: 15000 });
        const repaired = fs.readFileSync(file, 'utf8');
        assert.match(repaired, /^tool_timeout_sec = 30/m);
        assert.ok(repaired.includes(original.match(/^cwd = .*$/m)[0]));
      }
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
    await row('.toolbar select, .toolbar .btn', 2);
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
    const input = (name, value) =>
      p
        .locator('dialog[open] [name="' + name + '"]')
        .last()
        .fill(value);
    const button = async (name) => {
      await p.locator('dialog[open]').last().getByRole('button', { name, exact: true }).click();
      await wait(260);
    };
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
    await hit('项目列表');
    await hit('新建项目');
    await input('name', '本机验收测试');
    await input('leadName', '甲');
    await button('保存项目');
    await hit('新建部门');
    await input('name', '造型部');
    await input('leadName', '乙');
    await button('保存部门');
    await hit('添加成员');
    await input('name', '丙');
    await input('role', '动作师');
    await button('保存成员');
    console.log('Team ready');
    await hit('任务');
    await p.getByText('还没有任务', { exact: true }).waitFor();
    await hit('新建任务');
    await input('title', '动作整理与导出');
    await input('criteria', '四组动作');
    await input('description', '按角色分工');
    await p.locator('[name=workload]').selectOption('heavy');
    await button('保存任务');
    await p.locator('dialog[open]').getByText('交给 Codex', { exact: true }).waitFor();
    await p
      .locator('dialog[open]')
      .getByText(/只更改状态并占用一个工作名额/)
      .waitFor();
    await button('标记为进行中');
    await button('更新进度');
    await input('progress', '75');
    await button('更新进度');
    await button('提交验收');
    await input('output', '第一版');
    await button('提交验收');
    await button('退回修改');
    await p
      .locator('dialog[open]')
      .getByText(/退回给「丙」修改/)
      .waitFor();
    await input('feedback', '修改朝向');
    await button('退回修改');
    await button('关闭对话框');
    await hit('动作整理与导出');
    await button('编辑');
    await p
      .locator('dialog[open]')
      .getByText(/验收人不能接手/)
      .waitFor();
    assert.equal(await p.locator('[name=assigneeId] option').filter({ hasText: '乙' }).count(), 0);
    await p.locator('[name=workload]').selectOption('normal');
    await button('保存任务');
    await button('标记为进行中');
    await button('提交验收');
    await input('output', '第二版');
    await button('提交验收');
    await button('通过验收');
    await button('通过验收');
    await button('关闭');
    console.log('Pack lifecycle ready');
    await hit('汇报收件箱');
    await hit('提交汇报');
    await input('text', '动作素材已验收');
    await button('提交汇报');
    await hit('全部标为已读');
    await hit('只看未读');
    await p.getByText('没有未读汇报', { exact: true }).waitFor();
    await hit('只看未读');
    await p.getByText('动作素材已验收', { exact: true }).waitFor();
    await hit('活动记录');
    await p.getByText(/第 2 版通过验收/).waitFor();
    await hit('项目设置');
    await p.getByLabel('高负载任务上限').selectOption('3');
    await wait(450);
    await hit('组织架构');
    await hit('丙');
    await hit('编辑');
    await input('name', '丙新');
    await button('保存成员');
    await hit('成员列表');
    await wait(300);
    const { Store } = require('../core/store.cjs'),
      s = new Store(db);
    const pr = s.call('list')[0],
      snap = s.call('snapshot', { projectId: pr.id });
    assert.equal(snap.packs[0].status, 'done');
    assert.equal(snap.packs[0].revision, 2);
    assert.equal(snap.reports[0].read, true);
    assert.equal(snap.members[2].name, '丙新');
    assert.equal(s.call('getLimits').manual, 3);
    s.call('createMember', { departmentId: snap.departments[0].id, name: '另一会话丁', role: '动作师' });
    await p.getByText('另一会话丁', { exact: true }).waitFor();
    s.close();
    await hit('接入 Codex');
    await p.locator('.live-summary').waitFor();
    await p.locator('.setup-panel').getByText('正在检查…').waitFor({ state: 'hidden', timeout: 15000 });
    await verifySetupPrompt(app, p, pr.id);
    await hit('共享上下文');
    await hit('新建条目');
    await input('title', '文件检查');
    await input('content', '检查导出结果');
    await input('source', 'docs/checks.md');
    await button('保存条目');
    const reader = p.locator('.context-reader');
    await reader.getByText('检查导出结果').waitFor();
    await reader.getByText('编辑条目').click();
    await input('content', '检查文件名和导出结果');
    await button('保存条目');
    await p.getByLabel('查看版本').selectOption('1');
    await reader.getByText('检查导出结果', { exact: true }).waitFor();
    await reader.getByText('返回当前版本').click();
    await reader.getByText('归档', { exact: true }).click();
    await p.locator('.context-tabs').getByText('已归档').click();
    await reader.getByText('恢复条目').click();
    await p.locator('.context-tabs').getByText('使用中').click();
    await p.getByLabel('搜索共享上下文').fill('checks.md');
    await reader.getByText('检查文件名和导出结果').waitFor();
    await p.getByLabel('搜索共享上下文').fill('无结果');
    await p.locator('.context-empty').waitFor();
    await p.getByLabel('搜索共享上下文').fill('');
    await reader.getByText('编辑条目').click();
    await input('content', '未提交草稿');
    const external = new Store(db);
    const note = external.call('context', { projectId: pr.id }).items[0];
    external.call('saveContext', {
      projectId: pr.id,
      contextId: note.id,
      expectedVersion: note.version,
      content: '外部更新',
    });
    external.close();
    await reader.getByText('外部更新').waitFor();
    await button('保存条目');
    await p
      .locator('dialog')
      .getByText(/版本已变化/)
      .waitFor();
    assert.equal(await p.locator('dialog [name="content"]').inputValue(), '未提交草稿');
    await button('取消');
    console.log('Shared context, version history, archive, restore and concurrent editing verified');
    await hit('组织架构');
    console.log('Activity, inbox, resources and IPC automatic refresh ready');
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
