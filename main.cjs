'use strict';
const { app, BrowserWindow, ipcMain, dialog, clipboard, protocol } = require('electron');
const path = require('node:path'),
  fs = require('node:fs');
const { Store, defaultDbPath } = require('./core/store.cjs');
const { createSessionObserver } = require('./core/session-observer.cjs');
const notifications = require('./core/notifications.cjs');
const hw = require('./core/capacity.cjs');
const { pathToFileURL } = require('node:url');
const populate = require('./demo.cjs');
const page = pathToFileURL(path.join(__dirname, 'dist/index.html')).href;
const setup = path.join(__dirname, 'bridge', 'setup.cjs');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
async function registration() {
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
    return {
      state: 'error',
      message: '未找到 Node.js。请安装 22.x（至少 22.16.0）或 24 及以上版本后重开应用。',
    };
  try {
    const { stdout } = await execFile(node, ['--no-warnings', setup, '--check', '--json'], {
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
const base = path.dirname(defaultDbPath());
const observeSessions = createSessionObserver();
let displayedProject;
let win, db, example, watcher, version, activityExpiry;

function reader() {
  if (db || !fs.existsSync(defaultDbPath())) return db;
  // An MCP client owns initialization and migrations. A new installation may have no DB yet.
  const store = new Store(defaultDbPath(), { readOnly: true });
  try {
    if (!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='projects'").get()) return;
    version = store.db.prepare('PRAGMA data_version');
    db = store;
    return db;
  } finally {
    if (!db) store.close();
  }
}
if (process.env.AGENTOFFICE_DB) app.setPath('userData', path.join(base, 'electron-state'));
if (process.platform === 'win32') {
  app.setAppUserModelId('AgentOffice.Desktop');
  app.setToastActivatorCLSID('80561ec0-bbdb-4cc0-9fb4-a967414d6bd9');
}
const notify = (event) => {
  if (win && !win.isDestroyed()) win.webContents.send('changed', event);
};
const notices = new Set();
function showCompletion({ projectId, id, projectName, ownerName }) {
  // Keep the report itself out of the lock screen and notification history.
  const notice = notifications.createNotification({
    title: projectName + ' · 任务已完成',
    body: ownerName + ' 已提交完成汇报，点击查看。',
    icon: path.join(__dirname, 'icon.png'),
  });
  if (!notice) return;
  const release = () => notices.delete(notice);
  notice.once('click', () => {
    release();
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    notify({ type: 'openReport', projectId, reportId: id });
  });
  notice.once('close', release);
  notice.once('failed', () => {
    release();
    console.warn('系统通知发送失败，完成汇报仍可在收件箱查看。');
  });
  notices.add(notice);
  try {
    notice.show();
  } catch (error) {
    release();
    throw error;
  }
}
function demo() {
  if (example) return example;
  example = new Store(':memory:');
  // Seed a static timeline, even when the user's machine is already busy.
  // No example work is actually launched.
  example.capacity = () => ({ maxHeavy: 6 });
  populate(example);
  example.capacity = hw.capacity;
  example.db.exec('PRAGMA query_only=ON');
  return example;
}
function load(projectId) {
  const projects = reader()?.call('list') || [];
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
  clearTimeout(activityExpiry);
  const expiry = Math.min(...snap.members.filter((m) => m.activity).map((m) => Date.parse(m.activity.expiresAt)));
  if (Number.isFinite(expiry))
    activityExpiry = setTimeout(() => notify(), Math.max(1, expiry - Date.now() + 10));
  displayedProject = id === 'example' ? null : id;
  return { ...snap, projects, demo: id === 'example' };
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
  if (action === 'sessionStates') {
    // Never accept file paths or thread IDs from the renderer. Recheck bindings on every read.
    if (!displayedProject || arg?.projectId !== displayedProject) return {};
    const rows = db.db.prepare("SELECT sessionId FROM members WHERE projectId=? AND sessionId<>''").all(displayedProject);
    return observeSessions(rows.map((m) => m.sessionId));
  }
  if (action === 'context') return (arg.demo ? demo() : db).call('context', arg.params);
  if (action === 'heavyLog') {
    return require('./bridge/tools.cjs').invoke(arg.demo ? demo() : db, 'heavyLog', arg.params);
  }
  if (action === 'previewStatus') {
    return require('./bridge/tools.cjs').invoke(arg.demo ? demo() : db, 'status', arg.params);
  }
  if (action === 'registration') return registration();
  if (action === 'config') return { db: defaultDbPath(), setup, version: app.getVersion() };
  if (action === 'copy') {
    clipboard.writeText(String(arg.text));
    return true;
  }
  if (action === 'resources') {
    hw.probeGPU();
    return (arg.demo ? demo() : db).call('getLimits', { projectId: arg.projectId });
  }
  throw new Error('桌面端仅支持查看');
}
async function main() {
  // Electron registers the portable build's Start Menu shortcut asynchronously
  // on first use. Prepare it before the first report, never from a test copy.
  if (process.platform === 'win32' && app.isPackaged && !process.env.AGENTOFFICE_DB) {
    try {
      require('electron').Notification.isSupported();
    } catch {
      console.warn('暂时无法初始化系统通知。');
    }
  }
  // Only resolve immutable project/revision pairs. No file path enters this protocol.
  protocol.handle('agentoffice-cover', (request) => {
    const match = /^agentoffice-cover:\/\/local\/([a-f0-9-]{36})\/([a-f0-9]{24})$/.exec(request.url);
    const row = request.method === 'GET' && match && reader()?.coverImage(match[1], match[2]);
    if (!row || !['image/png', 'image/jpeg', 'image/webp'].includes(row.mimeType))
      return new Response(null, { status: 404 });
    return new Response(row.image, {
      headers: { 'Content-Type': row.mimeType, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' },
    });
  });
  hw.detectHardware();
  hw.probeGPU();
  let last, lastContent, completions;
  try {
    completions = notifications.completionFeed(reader()?.db);
  } catch {
    // The first MCP client may still be initializing the database.
  }
  // Local SQLite version check only. No network calls and no model polling.
  watcher = setInterval(() => {
    try {
      reader();
      const next = version?.get().data_version;
      if (next !== last) {
        // Sampling advances SQLite's data_version too. Reload project views
        // only for workflow events or changes to the admission log.
        const content = db?.db.prepare("SELECT 1 FROM sqlite_master WHERE name='officePressure'").get()
          ? db.db
              .prepare(
                `
          SELECT (SELECT max(rowid) FROM events) event,
            (SELECT max(seq) FROM heavyStarts) admission,
            (SELECT count(*) FROM heavyStarts WHERE seq > (SELECT max(seq)-50 FROM heavyStarts)
               AND samples IS NOT NULL) observed`,
              )
              .get()
          : next;
        const stamp = JSON.stringify(content);
        if (lastContent !== stamp) {
          notify();
          completions ??= notifications.completionFeed(db.db);
          for (const report of completions(db.db)) {
            try {
              showCompletion(report);
            } catch {
              console.warn('系统通知不可用，完成汇报仍可在收件箱查看。');
            }
          }
        }
        lastContent = stamp;
        last = next;
      }
      hw.readCPU();
    } catch {}
  }, 1100);
  ipcMain.handle('office', async (e, action, payload) => {
    if (e.sender !== win.webContents || e.senderFrame?.url !== page)
      return { ok: false, error: '请求来源无效' };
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
    clearTimeout(activityExpiry);
    db?.close();
    example?.close();
    app.quit();
  });
}
