'use strict';

// Keep the stdio transport and this loader resident. A release is a digest of
// fixed files in this installation, never a path or code supplied by an MCP call.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const marker = path.join(__dirname, 'release.sha256');
const files = ['./tools.cjs', './guide.cjs', './status.cjs', '../core/store.cjs', '../core/capacity.cjs'].map(
  (file) => path.resolve(__dirname, file),
);

function revision() {
  const hash = createHash('sha256');
  for (const file of files) hash.update(fs.readFileSync(file)).update('\0');
  return hash.digest('hex');
}

function published() {
  const value = fs.readFileSync(marker, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(value)) throw Error('MCP 发布标记不完整');
  return value;
}

function accepts(field, next) {
  if (!next) return false;
  const { description: oldHelp, enum: before, ...oldSpec } = field;
  const { description: newHelp, enum: after, ...newSpec } = next;
  return isDeepStrictEqual(oldSpec, newSpec) && (!after || before?.every((v) => after.includes(v)));
}

// Cached clients must still be able to call everything they negotiated.
// Allow new tools and optional parameters, never silently change permissions.
function compatible(current, next) {
  for (const tool of current) {
    const replacement = next.find((t) => t.name === tool.name);
    if (!replacement || !isDeepStrictEqual(tool.annotations, replacement.annotations)) return false;
    const { properties, ...rest } = tool.inputSchema;
    const { properties: extras, ...updated } = replacement.inputSchema;
    if (!isDeepStrictEqual(rest, updated)) return false;
    for (const [key, field] of Object.entries(properties)) {
      if (!accepts(field, extras[key])) return false;
    }
  }
  return true;
}

function load(id, current) {
  if (revision() !== id) throw Error('MCP 文件不完整或发布标记与文件不符');
  // Load as one CommonJS graph. All local imports are eager. Restore the
  // caller's module cache even if an import or the smoke test fails.
  const saved = files.map((file) => require.cache[file]);
  const count = module.children.length;
  try {
    for (const file of files) delete require.cache[file];
    const api = require('./tools.cjs');
    if (revision() !== id) throw Error('MCP 文件正在更新');
    const { tools, instructions, invoke, lazyStore } = api;
    if (
      !Array.isArray(tools) ||
      !instructions ||
      typeof invoke !== 'function' ||
      typeof lazyStore !== 'function' ||
      !tools.some((t) => t.name === 'list') ||
      new Set(tools.map((t) => t.name)).size !== tools.length ||
      tools.some((t) => !t.name || t.inputSchema?.type !== 'object' || !t.inputSchema.properties)
    )
      throw Error('MCP 工具定义无效');
    if (current && !compatible(current.tools, tools)) throw Error('接口不兼容，此连接继续使用旧版');
    if (current) {
      const { Store } = require('../core/store.cjs');
      const db = new Store(':memory:');
      try {
        if (!Array.isArray(invoke(db, 'list', {}))) throw Error('MCP 自检失败');
      } finally {
        db.close();
      }
    }
    return { id, tools, instructions, invoke, db: lazyStore() };
  } finally {
    module.children.splice(count);
    files.forEach((file, i) => {
      if (saved[i]) require.cache[file] = saved[i];
      else delete require.cache[file];
    });
  }
}

function writeMarker(file, id) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, id + '\n', { flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function publish() {
  const id = revision();
  const candidate = load(id, { tools: [] });
  candidate.db.close();
  writeMarker(marker, id);
  return id;
}

function watch(refresh) {
  let timer, watcher;
  try {
    watcher = fs.watch(__dirname, { persistent: false }, (_, file) => {
      if (file && file !== path.basename(marker)) return;
      clearTimeout(timer);
      timer = setTimeout(refresh, 150).unref();
    });
    watcher.on('error', () => watcher.close());
  } catch {
    // Request-time checks still work on filesystems without watch support.
  }
  return () => {
    clearTimeout(timer);
    watcher?.close();
  };
}

if (require.main === module && process.argv[2] === '--publish') console.log(publish());
module.exports = { published, revision, load, publish, watch, writeMarker };
