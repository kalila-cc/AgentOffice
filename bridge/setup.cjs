#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs');
const { createInterface } = require('node:readline');
const { locateCodex } = require('../runner/codex.cjs');

const script = path.join(__dirname, 'mcp.cjs');
const target = { command: process.execPath, args: ['--no-warnings', script], cwd: __dirname };
const samePath = (a, b) => typeof a === 'string' && path.isAbsolute(a) && path.relative(a, b) === '';
const error = (message) => ({ state: 'error', message });
const blocked = (message) => ({ state: 'blocked', message });
const registered = { state: 'registered', message: '服务脚本和启动目录已核对。' };

function probe() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (!(major >= 24 || (major === 22 && minor >= 16)))
    return error('请使用 Node.js 22.x（至少 22.16.0）或 24 及以上版本。');
  try {
    const db = new (require('node:sqlite').DatabaseSync)(':memory:');
    const supported = typeof db.isTransaction === 'boolean';
    db.close();
    if (!supported) throw new Error();
    const live = require('./live.cjs');
    if (live.published() !== live.revision())
      return error('MCP 文件尚未更新完整，请检查安装目录中的 bridge 和 core。');
    // Capability discovery never opens the project database or calls a model.
    const service = require('./mcp.cjs').server();
    const request = (id, method, params) => service.receive(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    request(1, 'initialize', { protocolVersion: '2025-06-18' });
    const tools = request(2, 'tools/list', {}).result.tools;
    service.close();
    if (!tools.some((tool) => tool.name === 'list')) throw new Error();
  } catch {
    return error('无法加载 AgentOffice 服务。请检查 Node.js 的 SQLite 支持和应用文件是否完整。');
  }
}

// Inspect user and effective settings separately. Never adopt a same-named
// server from a different installation, profile or managed config layer.
function userLayer(layers) {
  return layers?.find((layer) => layer.name?.type === 'user' && !layer.name.profile);
}
function inspect({ config, layers }) {
  const user = userLayer(layers);
  if (!user?.version || user.disabledReason || !user.config || !config?.mcp_servers)
    return error('无法确认 Codex 用户配置，请检查命令行工具和 config.toml。');
  const local = user.config.mcp_servers?.agentoffice;
  const active = config.mcp_servers.agentoffice;
  if (layers.some((l) => l !== user && l.config?.mcp_servers?.agentoffice))
    return blocked('其他配置中已有 agentoffice。请先核对 Codex 的配置来源。');
  if (local === undefined && active === undefined)
    return { state: 'missing', message: '将把 AgentOffice 添加到当前用户的 Codex 配置，并固定服务启动目录。' };
  if (local?.enabled === false || active?.enabled === false)
    return blocked('agentoffice 已停用。如需使用，请先在 Codex 中启用它。');
  if (
    active?.enabled !== true ||
    active.disabled_tools?.includes('list') ||
    (active.enabled_tools && !active.enabled_tools.includes('list'))
  )
    return blocked('当前配置不允许调用 agentoffice 的 list。请检查 Codex 中的工具权限。');
  const matches = (s) =>
    s &&
    !s.url &&
    (!s.environment_id || s.environment_id === 'local') &&
    (samePath(s.command, target.command) || ['node', 'node.exe'].includes(s.command)) &&
    Array.isArray(s.args) &&
    (s.args.length === 1 || (s.args.length === 2 && s.args[0] === '--no-warnings')) &&
    samePath(s.args.at(-1), script);
  if (!matches(local) || !matches(active))
    return blocked('同名服务的启动命令或脚本路径不同，已保留原配置。请查看 README.md 中的「核对和迁移配置」。');
  if (!samePath(local.cwd, __dirname))
    return { state: 'needsCwd', message: '服务可能依赖已失效的会话目录。修复时只更新启动目录。' };
  if (!samePath(active.cwd, __dirname)) return blocked('启动目录被其他配置覆盖，请检查 Codex 配置。');
  return registered;
}

async function configure(rpc, apply = false) {
  const read = () => rpc('config/read', { includeLayers: true });
  const before = await read();
  const result = inspect(before);
  if (!apply || !['missing', 'needsCwd'].includes(result.state)) return result;
  const repair = result.state === 'needsCwd';
  const user = userLayer(before.layers);
  try {
    // Codex owns TOML parsing and checks the version before saving. No
    // intermediate registration without cwd, and no blind retry on conflict.
    const saved = await rpc('config/value/write', {
      keyPath: repair ? 'mcp_servers.agentoffice.cwd' : 'mcp_servers.agentoffice',
      value: repair ? __dirname : target,
      mergeStrategy: 'upsert',
      expectedVersion: user.version,
    });
    if (saved.status !== 'ok' || inspect(await read()).state !== 'registered')
      return error('无法确认配置已生效。请重新检查，核对是否有其他配置覆盖。');
    return { state: 'registered', message: repair ? '已修复启动目录并核对配置。' : '已注册并核对启动目录。' };
  } catch {
    return error('无法确认写入结果。配置可能已更改或不可写，请重新检查。');
  }
}

// Explorer doesn't inherit the PATH additions made inside a Codex session.
// Ask Windows for the installed app rather than guessing a versioned path.
async function desktopCodex() {
  const system = process.env.SystemRoot;
  if (process.platform !== 'win32' || !system || !path.isAbsolute(system)) return;
  const powershell = path.join(system, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const query =
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ' +
    '(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation';
  try {
    const { stdout } = await promisify(execFile)(
      powershell,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', query],
      { windowsHide: true, timeout: 2400, maxBuffer: 8192 },
    );
    const root = stdout.trim();
    if (!path.isAbsolute(root) || /[\r\n]/.test(root)) return;
    const file = path.join(root, 'app/resources/codex.exe');
    if (fs.statSync(file).isFile()) return fs.realpathSync.native(file);
  } catch {
    // The Store package or its PowerShell module may be unavailable.
  }
}

async function checkClients(apply, { locate = locateCodex, desktop = desktopCodex, run = runClient } = {}) {
  // The Electron caller allows 12 seconds for the whole check.
  const deadline = Date.now() + 10500;
  let binary;
  try {
    binary = locate();
  } catch {
    // A desktop-only install may not have a standalone CLI.
  }
  if (binary) {
    const result = await run(binary, apply, 7500);
    if (result) return result;
  }
  const bundled = await desktop();
  if (bundled && !samePath(binary, bundled) && deadline - Date.now() > 500) {
    const result = await run(bundled, apply, deadline - Date.now());
    if (result) return result;
  }
  if (!binary && !bundled) return error('未找到 Codex 命令行工具。请安装 Codex CLI，重开 AgentOffice 后再检查。');
  return error('本机的 Codex CLI 无法读取配置。请检查版本兼容性和 config.toml，暂时无需重新注册。');
}

// Only configuration RPCs over local stdio. Do not log raw config, stderr
// or RPC errors, which may contain unrelated credentials.
async function runClient(binary, apply, timeout) {
  const child = spawn(binary, ['app-server'], {
    cwd: __dirname,
    windowsHide: true,
    timeout,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  child.on('error', () => child.stdout.destroy());
  child.stdin.on('error', () => child.kill());
  let id = 0,
    receivedConfig = false;
  const send = (data) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n');
  async function rpc(method, params) {
    send({ id: ++id, method, params });
    for (;;) {
      const line = await lines.next();
      if (line.done) throw new Error();
      const reply = JSON.parse(line.value);
      if (reply.id !== id || reply.method) continue;
      if (reply.error) throw new Error();
      if (method === 'config/read') receivedConfig = true;
      return reply.result;
    }
  }
  try {
    await rpc('initialize', { clientInfo: { name: 'agentoffice', version: require('../package.json').version } });
    send({ method: 'initialized', params: {} });
    return await configure(rpc, apply);
  } catch {
    // Switching binaries is only safe before the first successful read.
    // Never repeat a write or bypass a disabled/conflicting registration.
    return receivedConfig ? error('无法确认 Codex 配置，请重新检查。') : null;
  } finally {
    child.stdin.end();
    // Some CLI versions keep watching for config changes after stdin closes.
    const shutdown = setTimeout(() => child.kill(), 1000).unref();
    child.once('close', () => clearTimeout(shutdown));
  }
}

async function main(args) {
  const flags = args.filter((arg) => arg !== '--json');
  if (flags.length > 1 || (flags.length && !['--check', '--apply'].includes(flags[0]))) {
    console.error('node bridge/setup.cjs [--check | --apply]');
    process.exitCode = 2;
    return;
  }
  const result = probe() || (await checkClients(flags[0] === '--apply'));
  const revision = result.state === 'registered' ? require('./live.cjs').published().slice(0, 12) : undefined;
  if (args.includes('--json')) console.log(JSON.stringify({ ...result, revision }));
  else {
    console.log(result.message);
    if (result.state === 'registered')
      console.log(
        '已安装 MCP 版本 ' +
          revision +
          '。在目标会话原生调用 list 验证连接，用 guide 的 runtime.revision 核对运行版本。旧连接可等工作结束后再重连。',
      );
    else if (['missing', 'needsCwd'].includes(result.state)) console.log('确认接入后，使用 --apply 执行。');
    if (result.state !== 'registered') process.exitCode = 1;
  }
}

if (require.main === module)
  main(process.argv.slice(2)).catch(() => {
    console.error('AgentOffice 接入检查失败。请检查本机运行环境。');
    process.exitCode = 1;
  });
module.exports = { configure, checkClients };
