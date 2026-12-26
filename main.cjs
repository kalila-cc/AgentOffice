'use strict';
const { app, BrowserWindow, ipcMain, dialog, clipboard } = require('electron');
const path = require('node:path'),
  fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { Store, defaultDbPath } = require('./core/store.cjs');
const hw = require('./core/capacity.cjs');
const { createQueue, authorizationStamp } = require('./runner/queue.cjs');
const { createRunner } = require('./runner/index.cjs');
const { pathToFileURL } = require('node:url');
const populate = require('./demo.cjs');
const page = pathToFileURL(path.join(__dirname, 'dist/index.html')).href;
const setup = path.join(__dirname, 'bridge', 'setup.cjs');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
async function registration(apply) {
  // Use the system runtime that Codex can launch independently of Electron.
  const node = (process.env.PATH || '')
    .split(path.delimiter)
    .map((s) => s.replace(/^"|"$/g, ''))
    .filter((dir) => path.isAbsolute(dir))
    .map((dir) => path.join(dir, process.platform === 'win32' ? 'node.exe' : 'node'))
    .find((file) => {
      try {
        return fs.statSync(file).isFile();
      } catch {
        return false;
      }
    });
  if (!node)
    return { state: 'error', message: '未找到 Node.js。请安装 22.x（至少 22.16.0）或 24 及以上版本后重开应用。' };
  try {
    const { stdout } = await execFile(node, ['--no-warnings', setup, apply ? '--apply' : '--check', '--json'], {
      cwd: path.dirname(setup),
      windowsHide: true,
      timeout: 12000,
      maxBuffer: 16384,
    });
    return JSON.parse(stdout);
  } catch {
    return { state: 'error', message: '接入脚本未正常完成。请检查 Node.js 和应用文件，重新检查配置。' };
  }
}
const base = path.dirname(defaultDbPath()),
  exampleFile = path.join(base, 'example.sqlite');
const allow = new Set([
  'saveContext',
  'createProject',
  'updateProject',
  'createDepartment',
  'updateDepartment',
  'createMember',
  'updateMember',
  'createPack',
  'updatePack',
  'startPack',
  'progressPack',
  'blockPack',
  'submitPack',
  'reviewPack',
  'report',
  'readReports',
]);
let win,
  queue,
  db,
  example,
  runner,
  watcher,
  monitor,
  closing = false;
if (process.env.AGENTOFFICE_DB) app.setPath('userData', path.join(base, 'electron-state'));
const notify = (event) => {
  if (win && !win.isDestroyed()) win.webContents.send('changed', event);
};
function demo() {
  if (example) return example;
  example = new Store(exampleFile);
  if (!example.call('list').length) populate(example);
  return example;
}
function load(projectId) {
  const projects = db.call('list');
  const id =
    projectId === 'example'
      ? 'example'
      : projects.find((p) => p.id === projectId)?.id || projects.find((p) => !p.archived)?.id || 'example';
  const store = id === 'example' ? demo() : db;
  const snap = store.call('snapshot', {
    includeContext: true,
    projectId: id === 'example' ? store.call('list')[0].id : id,
    includeLimits: true,
  });
  const managed = snap.members
    .filter(
      (m) =>
        m.sessionId &&
        /^[a-fA-F0-9-]{36}$/.test(m.sessionId) &&
        fs.existsSync(path.join(base, 'managed-threads', m.sessionId + '.json')),
    )
    .map((m) => m.id);
  return { ...snap, projects, demo: id === 'example', running: runner.list(), queued: queue.list(), managed };
}
async function handle(action, arg) {
  if (action === 'theme') {
    const light = arg.mode === 'light';
    const color = light ? '#fbfaf7' : '#1c1e23';
    win.setTitleBarOverlay({ color, symbolColor: light ? '#282930' : '#f5f3eb', height: 51 });
    win.setBackgroundColor(color);
    return true;
  }
  if (action === 'load') return load(arg.projectId);
  if (action === 'context') return (arg.demo ? demo() : db).call('context', arg.params);
  if (action === 'previewStatus') {
    return require('./bridge/tools.cjs').invoke(arg.demo ? demo() : db, 'status', arg.params);
  }
  if (action === 'registration' || action === 'setup') return registration(action === 'setup');
  if (action === 'config') return { db: defaultDbPath(), setup, version: app.getVersion() };
  if (action === 'copy') {
    clipboard.writeText(String(arg.text));
    return true;
  }
  if (action === 'resources') {
    hw.probeGPU();
    return (arg.demo ? demo() : db).call('getLimits');
  }
  if (action === 'limits') {
    return (arg.demo ? demo() : db).call('setLimits', { maxHeavy: arg.maxHeavy });
  }
  if (action === 'cancel') {
    return queue.cancel(arg.packId);
  }
  if (action === 'write' && allow.has(arg.op)) {
    if (arg.demo && ['createProject', 'updateProject'].includes(arg.op))
      throw new Error('请先在「项目列表」中新建自己的项目。');
    const store = arg.demo ? demo() : db;
    if (
      !arg.demo &&
      runner
        .list()
        .some(
          (r) =>
            arg.args.packId === r.packId ||
            arg.args.memberId === r.memberId ||
            (arg.op === 'updateProject' && arg.args.archived && arg.args.projectId === r.projectId),
        )
    )
      throw new Error('Codex 正在执行这项任务。请等它完成，或先在任务详情中停止执行。');
    return store.call(arg.op, arg.args);
  }
  if (action === 'delegate') {
    const { packId } = arg;
    const pack = db.call('getPack', { packId });
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      properties: ['openDirectory', 'createDirectory'],
      title: '选择允许 Codex 读写的项目文件夹',
      buttonLabel: '选择文件夹',
    });
    if (canceled) return false;
    const cwd = filePaths[0];
    if (JSON.stringify(pack) !== JSON.stringify(db.call('getPack', { packId })))
      throw new Error('任务已更改，请核对最新内容后重新授权。');
    hw.probeGPU();
    const stamp = () =>
      authorizationStamp(db.call('snapshot', { projectId: pack.projectId, executionOnly: true }), packId, cwd);
    const initial = stamp();
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      title: '允许 Codex 执行这项任务吗？',
      buttons: ['取消', '授权执行一次'],
      defaultId: 0,
      cancelId: 0,
      message: pack.title,
      detail:
        'Codex 会使用当前登录的账号，在下方文件夹中读取和修改文件，可能消耗额度。请核对任务内容、适用的共享上下文和文件夹。确认后，任务会在条件满足时自动执行一次。排队期间可以取消。\n\n' +
        cwd +
        '\n\n' +
        (pack.description || '') +
        '\n\n验收标准\n' +
        (pack.criteria || '未填写'),
    });
    if (!response) return false;
    if (initial !== stamp()) throw new Error('任务已更改，请核对最新内容后重新授权。');
    return queue.enqueue(packId, cwd);
  }
  if (action === 'stop') {
    await runner.stop(arg.packId);
    return true;
  }
  throw new Error('未知操作');
}
async function main() {
  hw.detectHardware();
  hw.probeGPU();
  db = new Store();
  runner = createRunner({ store: db, dataDir: base, onChange: notify });
  queue = createQueue({ store: db, runner, onChange: notify });
  monitor = new DatabaseSync(defaultDbPath(), { readOnly: true });
  const read = monitor.prepare('PRAGMA data_version');
  let last = read.get().data_version;
  // Local SQLite version check only. No network calls and no model polling.
  watcher = setInterval(() => {
    try {
      const v = read.get().data_version;
      if (v !== last) {
        last = v;
        notify();
      }
      hw.readCPU();
      if (queue.list().length || runner.list().length) {
        hw.probeGPU();
        queue.tick();
      }
    } catch {}
  }, 1100);
  ipcMain.handle('office', async (e, action, payload) => {
    if (e.sender !== win.webContents || e.senderFrame?.url !== page) return { ok: false, error: '请求来源无效' };
    try {
      return { ok: true, value: await handle(action, payload) };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  win = new BrowserWindow({
    title: 'AgentOffice',
    width: 1510,
    height: 948,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    backgroundColor: '#1c1e23',
    icon: path.join(__dirname, 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#1c1e23', symbolColor: '#f5f3eb', height: 51 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
    },
  });
  win.setMenu(null);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.session.setPermissionRequestHandler((w, p, cb) => cb(false));
  win.once('ready-to-show', () => win.show());
  win.on('close', async (e) => {
    if (closing) return;
    if (runner.list().length || queue.list().length) {
      e.preventDefault();
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning',
        message: '还有任务正在运行或排队，确定要退出吗？',
        detail: '退出后，排队的任务将取消授权。应用启动的 Codex 任务将停止并标记为受阻，已写入的文件会保留。',
        buttons: ['继续运行', '停止并退出'],
        defaultId: 0,
        cancelId: 0,
      });
      if (response === 1) {
        closing = true;
        queue.close();
        await runner.close();
        win.close();
      }
    }
  });
  await win.loadURL(page);
}
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app
    .whenReady()
    .then(main)
    .catch((error) => {
      dialog.showErrorBox('AgentOffice 启动失败', error.message);
      app.quit();
    });
  app.on('window-all-closed', () => {
    clearInterval(watcher);
    queue?.close();
    monitor?.close();
    db?.close();
    example?.close();
    app.quit();
  });
}
