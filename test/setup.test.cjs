'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { configure, checkClients } = require('../bridge/setup.cjs');

const cwd = path.resolve(__dirname, '../bridge');
const service = { command: process.execPath, args: ['--no-warnings', path.join(cwd, 'mcp.cjs')], cwd };

test('从桌面启动时，独立 CLI 读不到配置可使用 Codex 自带的 CLI', async () => {
  const primary = path.join(cwd, 'npm', 'codex.exe');
  const bundled = path.join(cwd, 'app', 'resources', 'codex.exe');
  for (const available of [false, true]) {
    const calls = [];
    const result = await checkClients(false, {
      locate: () => {
        if (available) return primary;
        throw new Error('not on PATH');
      },
      desktop: async () => bundled,
      run: async (file, apply) => {
        calls.push([file, apply]);
        return file === bundled ? { state: 'registered' } : null;
      },
    });
    assert.equal(result.state, 'registered');
    assert.deepEqual(calls, available ? [[primary, false], [bundled, false]] : [[bundled, false]]);
  }
});

test('收到配置结果后不切换 CLI，不绕过冲突或重复写入', async () => {
  for (const state of ['blocked', 'registered', 'missing', 'needsCwd', 'error']) {
    const result = await checkClients(true, {
      locate: () => process.execPath,
      desktop: async () => assert.fail('不应尝试其他 CLI'),
      run: async () => ({ state }),
    });
    assert.equal(result.state, state);
  }
});

test('两个入口指向同一 CLI 时不重复尝试，读取失败不会被当成未注册', async () => {
  let calls = 0;
  const result = await checkClients(true, {
    locate: () => process.execPath,
    desktop: async () => process.execPath,
    run: async () => {
      calls++;
      return null;
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.state, 'error');
});

function config(record) {
  return {
    layers: [
      { name: { type: 'user' }, version: 'v1', config: { mcp_servers: record ? { agentoffice: record } : {} } },
    ],
    config: { mcp_servers: record ? { agentoffice: { enabled: true, ...record } } : {} },
  };
}

// No Codex installation, personal config or project database required.
async function simulate(before, { apply = true, after = config(service), reject } = {}) {
  const writes = [];
  let reads = 0;
  const result = await configure(async (method, params) => {
    if (method === 'config/read') return reads++ === 0 ? before : after;
    writes.push({ method, ...params });
    if (reject) throw new Error('private config content');
    return { status: 'ok' };
  }, apply);
  return { reads, writes, ...result };
}

test('接入检查默认只读，未注册、需修复和已注册均不写配置', async () => {
  for (const [input, expected] of [
    [config(), 'missing'],
    [config({ ...service, cwd: null }), 'needsCwd'],
    [config(service), 'registered'],
  ]) {
    const { state, writes } = await simulate(input, { apply: false });
    assert.equal(state, expected);
    assert.deepEqual(writes, []);
  }
  const repeated = await simulate(config(service));
  assert.equal(repeated.state, 'registered');
  assert.deepEqual(repeated.writes, []);
});

test('首次接入一次写入完整服务，使用配置版本并复查生效结果', async () => {
  const result = await simulate(config());
  assert.equal(result.state, 'registered');
  assert.equal(result.reads, 2);
  assert.deepEqual(result.writes, [
    {
      method: 'config/value/write',
      keyPath: 'mcp_servers.agentoffice',
      value: service,
      expectedVersion: 'v1',
      mergeStrategy: 'upsert',
    },
  ]);
});

test('同路径旧注册只修复启动目录，兼容不带 --no-warnings 的旧命令', async () => {
  for (const old of [null, 'relative', path.dirname(cwd)]) {
    const record = { command: 'node', args: [service.args[1]], cwd: old, tool_timeout_sec: 60 };
    const result = await simulate(config(record), { after: config({ ...record, cwd }) });
    assert.equal(result.state, 'registered');
    assert.deepEqual(result.writes, [
      {
        method: 'config/value/write',
        keyPath: 'mcp_servers.agentoffice.cwd',
        value: cwd,
        expectedVersion: 'v1',
        mergeStrategy: 'upsert',
      },
    ]);
  }
});

test('停用、其他安装、非标准命令、远程或受限工具都不会被接管', async () => {
  for (const extra of [
    { enabled: false },
    { command: 'wrapper' },
    { args: [path.join(cwd, 'old', 'mcp.cjs')] },
    { args: ['another-script', service.args[1]] },
    { url: 'https://example.org' },
    { disabled_tools: ['list'] },
    { enabled_tools: ['status'] },
    { environment_id: 'remote' },
  ]) {
    const result = await simulate(config({ ...service, cwd: null, ...extra }));
    assert.equal(result.state, 'blocked');
    assert.deepEqual(result.writes, []);
  }
});

test('缺少用户层、缺少版本或同名服务来自其他配置时不写入', async () => {
  const noVersion = config();
  delete noVersion.layers[0].version;
  const managed = config();
  managed.layers.push({ name: { type: 'system' }, config: { mcp_servers: { agentoffice: service } } });
  for (const input of [{}, noVersion, managed, { ...config(), config: config(service).config }]) {
    const result = await simulate(input);
    assert.ok(['blocked', 'error'].includes(result.state));
    assert.deepEqual(result.writes, []);
  }
});

test('版本冲突或写入后复查失败时不重复覆盖、不泄露原始配置、不误报成功', async () => {
  for (const options of [
    { reject: true },
    { after: config() },
    { after: config({ ...service, enabled: false }) },
  ]) {
    const result = await simulate(config(), options);
    assert.equal(result.state, 'error');
    assert.equal(result.writes.length, 1);
    assert.doesNotMatch(result.message, /private config/);
  }
});
